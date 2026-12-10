import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { analyser, etatReprise, rapportApercu, rapportDuLot, reprendre, sourceDuLot } from "@/modules/reprise/reprise";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Reprise des données sur base réelle : l'analyse n'écrit rien ; la reprise
// crée ce qui manque sans toucher ce que SIRI tient, reconnaît ce qui y est
// déjà, écarte ce qui le contredit ; le rapport et la source sont gardés,
// immuables ; le journal reste intact.

const S3 = process.env.ESSAI_S3_ENDPOINT;
const d = ESSAI_PG_URL && S3 ? describe : describe.skip;
const JOUR = "2026-12-10";
const octets = (t: string) => new TextEncoder().encode(t);
const avec = (c: Compte, ...droits: Droit[]): Compte => ({ ...c, droits: new Set([...c.droits, ...droits]) });

const AMM = [
  "N° AMM;Nom du produit;DCI;Dosage;Forme;Voie;Présentation;Titulaire;Pays titulaire;Fabricant;Pays fabricant;Date de délivrance;Date d'expiration;Statut",
  // 2 : nouvelle AMM, titulaire connu sous une autre graphie
  "BJ-AMM-2019-0042;Amoxi Fictif 500;Amoxicilline + Acide clavulanique;500 mg + 62,5 mg;Comprimé pelliculé;Orale;Boîte de 16;LABORATOIRES FICTIFS S.A.;France;;;15/03/2019;14/03/2029;En vigueur",
  // 3 : nouvelle AMM, titulaire et fabricant inconnus
  "BJ-AMM-2020-0007;Paracétamol Fictif;Paracétamol;500 mg;Comprimé;Orale;;Nouveau Labo Ltd;Inde;Usine Fictive;Inde;02/02/2020;01/02/2025;Expirée",
  // 4 : déjà dans SIRI, mêmes valeurs
  "bj-amm-0001;Produit Existant;Ibuprofène;400 mg;;;;Laboratoires Fictifs SA;;;;01/01/2020;01/01/2025;",
  // 5 : dans SIRI avec une autre date de délivrance
  "BJ-AMM-0002;Autre Existant;;;;;;;;;;05/05/2019;;",
  // 6 : sans numéro
  ";Produit Orphelin;;;;;;;;;;",
  // 7 : doublon exact de la ligne 2
  "BJ-AMM-2019-0042;Amoxi Fictif 500;Amoxicilline + Acide clavulanique;500 mg + 62,5 mg;Comprimé pelliculé;Orale;Boîte de 16;LABORATOIRES FICTIFS S.A.;France;;;15/03/2019;14/03/2029;En vigueur",
].join("\r\n");

const ETAB = [
  "Numéro de licence;Type d'autorisation;Nom de l'établissement;Catégorie;Commune;Département;Responsable;Date de délivrance;Statut",
  "LIC-NEW-1;Licence;Pharmacie Nouvelle;Officine;Cotonou;Littoral;Dr Fictif;01/03/2022;",
  "AGR-NEW-1;Agrément;PHARMACIE NOUVELLE;Officine;cotonou;Littoral;;01/04/2022;",
  "LIC-NEW-2;Licence;Pharmacie du Port;Officine;Cotonou;Littoral;;01/05/2022;Suspendu",
  "LIC-OFF-0001;Licence;Pharmacie du Port;Officine;Cotonou;;;02/06/2021;",
  "LIC-X;Licence;Clinique Fictive;Clinique vétérinaire;Parakou;;;;",
].join("\n");

d("reprise des données (base et stockage réels)", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  let sql: Sql;
  let admin: Compte;
  let agent: Compte;
  const id: Record<string, string> = {};
  const qui = () => ({ compte: admin, adresseIp: "192.0.2.10" });
  const nb = async (table: string) => Number((await sql<{ n: string }[]>`select count(*) as n from ${sql(table)}`)[0]!.n);

  beforeAll(async () => {
    const aws = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await aws.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_reprise");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'reprise@essai.invalid', 'Reprise', 'Ada'),
        ('agents', 'agent@essai.invalid', 'Agent', 'Sans droit')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    admin = avec((await chargerCompte(sql, "bj", id.reprise!, JOUR))!, "administration.reprise");
    agent = (await chargerCompte(sql, "bj", id.agent!, JOUR))!;

    // Ce que SIRI tient déjà : un titulaire, deux AMM, une officine et sa licence.
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, pays) values ('{titulaire}', 'Laboratoires Fictifs SA', 'FR') returning id`;
    id.labo = o!.id;
    const p = await sql<{ id: string; nom: string }[]>`
      insert into produit (nom, titulaire_id) values ('Produit Existant', ${id.labo!}), ('Autre Existant', null) returning id, nom`;
    const prod = Object.fromEntries(p.map((x) => [x.nom, x.id]));
    await sql`insert into produit_substance (produit_id, rang, dci, dosage, unite) values (${prod["Produit Existant"]!}, 1, 'Ibuprofène', 400, 'mg')`;
    await sql`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le) values
        ('amm', 'BJ-AMM-0001', ${id.labo!}, ${prod["Produit Existant"]!}, 'valide', '2020-01-01', '2025-01-01', '2020-01-01'),
        ('amm', 'BJ-AMM-0002', null, ${prod["Autre Existant"]!}, 'valide', '2018-05-05', null, '2018-05-05')`;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, departement, statut) values ('Pharmacie du Port', 'OFFICINE', 'Cotonou', 'Littoral', 'actif') returning id`;
    id.port = e!.id;
    await sql`insert into autorisation (type, numero, etablissement_id, statut, delivree_le) values ('licence', 'LIC-OFF-0001', ${id.port!}, 'valide', '2021-06-02')`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("refuse qui n'a pas le droit, comme si rien n'existait", async () => {
    await expect(analyser(sql, agent, JOUR, "amm", "stock.csv", octets(AMM))).rejects.toBeInstanceOf(Introuvable);
    await expect(reprendre(sql, s3, { compte: agent, adresseIp: null }, JOUR, "amm", "stock.csv", octets(AMM))).rejects.toBeInstanceOf(Introuvable);
    await expect(etatReprise(sql, agent)).rejects.toBeInstanceOf(Introuvable);
  });

  it("l'analyse dit ce que ferait la reprise, sans rien écrire", async () => {
    const avant = await nb("autorisation");
    const a = await analyser(sql, admin, JOUR, "amm", "stock.csv", octets(AMM));
    expect(a.decompte).toEqual({ lignes: 6, reprise: 2, deja: 2, ecartee: 2, avertissements: 2 });
    expect(a.encodage).toBe("utf-8");
    expect(a.separateur).toBe("point-virgule");
    expect(a.lignes[0]!.sort).toBe("ecartee");
    const conflit = a.lignes.find((l) => l.cle === "BJ-AMM-0002")!;
    expect(conflit.anomalies[0]!.message).toContain("date de délivrance (SIRI : 05/05/2018 ; fichier : 05/05/2019)");
    expect(await nb("autorisation")).toBe(avant);
    expect(await nb("lot_reprise")).toBe(0);
    const csv = await rapportApercu(sql, admin, JOUR, "amm", "stock.csv", octets(AMM));
    expect(csv).toContain("Numéro d'AMM manquant.");
    expect(csv.split("\r\n")).toHaveLength(8); // BOM + en-tête, 6 lignes, fin
  });

  it("un fichier illisible ou sans rien à reprendre ne laisse ni lot ni journal", async () => {
    await expect(analyser(sql, admin, JOUR, "amm", "stock.xlsx", octets(AMM))).rejects.toThrow("format CSV");
    await expect(reprendre(sql, s3, qui(), JOUR, "amm", "stock.csv", octets("Nom;DCI\nA;B"))).rejects.toThrow("Colonne manquante");
    await expect(reprendre(sql, s3, qui(), JOUR, "amm", "vide.csv", octets("Numéro AMM;Nom\n;Sans numéro"))).rejects.toBeInstanceOf(ErreurMetier);
    expect(await nb("lot_reprise")).toBe(0);
    expect(Number((await sql`select count(*) as n from evenement where action = 'reprise'`)[0]!.n)).toBe(0);
  });

  it("reprend les AMM : crée ce qui manque, retrouve ce qui y est, n'écrit jamais par-dessus SIRI", async () => {
    const source = octets(AMM);
    const b = await reprendre(sql, s3, qui(), JOUR, "amm", "Stock AMM 2026.csv", source);
    expect(b.decompte).toEqual({ lignes: 6, reprise: 2, deja: 2, ecartee: 2, avertissements: 2 });
    expect(b.concordantes).toBe(4);
    expect(b.organisationsCreees).toBe(2);

    // La nouvelle AMM : titulaire existant retrouvé, composition, présentation, au répertoire public.
    const [x] = await sql<{ id: string; organisation_id: string; titulaire_id: string; forme: string; voie: string; statut: string; publiee_le: string; expire_le: string }[]>`
      select a.id, a.organisation_id, p.titulaire_id, p.forme, p.voie, a.statut, a.publiee_le::text, a.expire_le::text
      from autorisation a join produit p on p.id = a.produit_id where a.numero = 'BJ-AMM-2019-0042'`;
    expect(x).toMatchObject({ organisation_id: id.labo, titulaire_id: id.labo, forme: "COMPRIME_PELLICULE", voie: "ORALE", statut: "valide", publiee_le: "2019-03-15", expire_le: "2029-03-14" });
    expect(await sql`select dci, dosage::text, unite from produit_substance s join autorisation a on a.produit_id = s.produit_id where a.id = ${x!.id} order by rang`).toEqual([
      { dci: "Amoxicilline", dosage: "500", unite: "mg" },
      { dci: "Acide clavulanique", dosage: "62.5", unite: "mg" },
    ]);
    expect(await sql`select p.libelle from presentation p join autorisation a on a.produit_id = p.produit_id where a.id = ${x!.id}`).toEqual([{ libelle: "Boîte de 16" }]);
    expect((await sql`select 1 from repertoire_public where numero = 'BJ-AMM-2019-0042'`).length).toBe(1);

    // Titulaire et fabricant créés, avec leur pays et leur rôle.
    expect(await sql`select raison_sociale, types, pays from organisation where id <> ${id.labo!} order by raison_sociale`).toEqual([
      { raison_sociale: "Nouveau Labo Ltd", types: ["titulaire"], pays: "IN" },
      { raison_sociale: "Usine Fictive", types: ["fabricant"], pays: "IN" },
    ]);
    expect((await sql`select 1 from produit_fabricant f join autorisation a on a.produit_id = f.produit_id where a.numero = 'BJ-AMM-2020-0007' and f.operation = 'fabrication'`).length).toBe(1);

    // Ce que SIRI tenait n'a pas bougé.
    expect(await sql`select numero, delivree_le::text from autorisation where numero in ('BJ-AMM-0001', 'BJ-AMM-0002') order by numero`).toEqual([
      { numero: "BJ-AMM-0001", delivree_le: "2020-01-01" },
      { numero: "BJ-AMM-0002", delivree_le: "2018-05-05" },
    ]);
    expect(await nb("autorisation")).toBe(5);

    // Le rapport du lot : chaque ligne, son autorisation, sa concordance.
    const lignes = await sql<{ ligne: number; sort: string; autorisation_id: string | null; concordante: boolean }[]>`
      select ligne, sort, autorisation_id, concordante from ligne_reprise where lot_id = ${b.lotId} order by ligne`;
    expect(lignes.map((l) => [l.ligne, l.sort, l.concordante])).toEqual([
      [2, "reprise", true],
      [3, "reprise", true],
      [4, "deja", true],
      [5, "ecartee", false],
      [6, "ecartee", false],
      [7, "deja", true],
    ]);
    expect(lignes[5]!.autorisation_id).toBe(x!.id);
    const [lot] = await sql`select fichier_cle, sha256, encodage, lignes, reprises, deja, ecartees, concordantes from lot_reprise where id = ${b.lotId}`;
    expect(lot).toMatchObject({ sha256: createHash("sha256").update(source).digest("hex"), encodage: "utf-8", lignes: 6, reprises: 2, deja: 2, ecartees: 2, concordantes: 4 });
    expect(await s3.lire(lot!.fichier_cle as string)).toEqual(source);
    const [j] = await sql<{ details: Record<string, unknown> }[]>`select details from evenement where action = 'reprise' and entite_id = ${b.lotId}`;
    expect(j!.details).toMatchObject({ nature: "amm", fichier: "Stock AMM 2026.csv", reprises: 2, ecartees: 2, concordantes: 4 });

    const r = await rapportDuLot(sql, admin, b.lotId, JOUR);
    expect(r.nom).toBe("rapport-reprise-amm-2026-12-10.csv");
    expect(r.contenu).toContain("Déjà dans SIRI avec d'autres valeurs");
    await expect(rapportDuLot(sql, agent, b.lotId, JOUR)).rejects.toBeInstanceOf(Introuvable);
  });

  it("le même fichier repris une seconde fois est reconnu ; l'état compte chaque ligne une fois", async () => {
    const b = await reprendre(sql, s3, qui(), JOUR, "amm", "Stock AMM 2026.csv", octets(AMM));
    expect(b.decompte).toMatchObject({ reprise: 0, deja: 4, ecartee: 2 });
    expect(b.concordantes).toBe(4);
    expect(b.organisationsCreees).toBe(0);
    expect(await nb("autorisation")).toBe(5);
    const e = await etatReprise(sql, admin);
    expect(e.natures.amm).toMatchObject({ total: 5, enSiri: 3, aCorriger: 2 });
    expect(e.lots).toHaveLength(2);
    expect(e.lots[0]!.par).toBe("Ada Reprise");
    expect(e.aCorriger.map((x) => x.cle ?? x.libelle).sort()).toEqual(["BJ-AMM-0002", "Produit Orphelin"]);
  });

  it("reprend les établissements : un établissement retrouvé ou créé par nom et commune, ses licences et agréments", async () => {
    const b = await reprendre(sql, s3, qui(), JOUR, "etablissements", "etablissements.csv", octets(ETAB));
    expect(b.decompte).toEqual({ lignes: 5, reprise: 3, deja: 1, ecartee: 1, avertissements: 1 });
    expect(b.concordantes).toBe(4);
    const nouvelles = await sql<{ numero: string; type: string; statut: string; etablissement: string; categorie: string; responsable_nom: string | null }[]>`
      select a.numero, a.type, a.statut, e.nom as etablissement, e.categorie, e.responsable_nom
      from autorisation a join etablissement e on e.id = a.etablissement_id where a.numero like '%-NEW-%' order by a.numero`;
    expect(nouvelles).toEqual([
      { numero: "AGR-NEW-1", type: "agrement", statut: "valide", etablissement: "Pharmacie Nouvelle", categorie: "OFFICINE", responsable_nom: "Dr Fictif" },
      { numero: "LIC-NEW-1", type: "licence", statut: "valide", etablissement: "Pharmacie Nouvelle", categorie: "OFFICINE", responsable_nom: "Dr Fictif" },
      { numero: "LIC-NEW-2", type: "licence", statut: "suspendue", etablissement: "Pharmacie du Port", categorie: "OFFICINE", responsable_nom: null },
    ]);
    expect(await nb("etablissement")).toBe(2);
    // L'établissement retrouvé garde sa fiche ; l'avertissement le dit.
    expect((await sql`select statut from etablissement where id = ${id.port!}`)[0]!.statut).toBe("actif");
    const [l] = await sql<{ anomalies: { message: string }[] }[]>`select anomalies from ligne_reprise where lot_id = ${b.lotId} and ligne = 4`;
    expect(l!.anomalies[0]!.message).toContain("Rattachée à l'établissement déjà inscrit « Pharmacie du Port »");
    expect((await etatReprise(sql, admin)).natures.etablissements).toMatchObject({ total: 5, enSiri: 4, aCorriger: 1 });
  });

  it("le fichier source se télécharge par un lien signé, journalisé ; le rapport ne se modifie ni ne s'efface", async () => {
    const [lot] = await sql<{ id: string }[]>`select id from lot_reprise where nature = 'etablissements'`;
    const url = await sourceDuLot(sql, s3, qui(), lot!.id);
    expect(url).toContain("X-Amz-Signature");
    expect(await (await fetch(url)).text()).toBe(ETAB);
    expect((await sql`select 1 from evenement where action = 'telechargement' and entite = 'lot_reprise' and entite_id = ${lot!.id}`).length).toBe(1);
    await expect(sourceDuLot(sql, s3, { compte: agent, adresseIp: null }, lot!.id)).rejects.toBeInstanceOf(Introuvable);
    await expect(sql`update lot_reprise set concordantes = 0 where id = ${lot!.id}`).rejects.toThrow("ne se modifient pas");
    await expect(sql`delete from ligne_reprise where lot_id = ${lot!.id}`).rejects.toThrow("ne se modifient pas");
    await expect(sql`truncate ligne_reprise`).rejects.toThrow();
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
