import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { PAYS } from "@/lib/pays";
import { creerStockage } from "@/lib/stockage";
import { franchir, ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import type { Conversion } from "@/modules/documents/gotenberg";
import { finaliserEnvoi, ouvrirEnvoi, recevoirMorceau, type Contexte } from "@/modules/ged/pieces";
import { constatGbt, preuvesVersees } from "@/modules/pilotage/gbt";
import { donneesPilotage } from "@/modules/pilotage/pilotage";
import { produirePreuves, produireRapport, releveOffre } from "@/modules/pilotage/rapport";
import { chercherEtablissements, nombreEtablissementsPublics } from "@/modules/referentiels/etablissements-publics";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Pilotage sur base réelle : constat des preuves GBT, pièces versées sur un
// indicateur (internes, réservées à qui en a le droit), établissements agréés
// lus dans la seule vue publique, relevé des indicateurs de l'offre, rapports
// et dossier de preuves journalisés avec leur empreinte, journal intact.

const S3 = process.env.ESSAI_S3_ENDPOINT;
const d = ESSAI_PG_URL && S3 ? describe : describe.skip;
const JOUR = "2026-12-10";
const MAINTENANT = new Date("2026-12-10T09:00:00Z");
const sha = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");
const avec = (c: Compte, ...droits: Droit[]): Compte => ({ ...c, droits: new Set([...c.droits, ...droits]) });

d("pilotage : preuves GBT et rapports (base et stockage réels)", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let numero = "";
  const ctx = (compte: Compte): Contexte => ({ sql, stockage: s3, compte, jour: JOUR });
  /** Le convertisseur des essais : un faux PDF qui garde le HTML reçu. */
  const recus: Conversion[] = [];
  const convertir = async (x: Conversion) => {
    recus.push(x);
    return new TextEncoder().encode(`%PDF-1.7\n${x.titre}\n${recus.length}`);
  };

  beforeAll(async () => {
    const admin = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await admin.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_pilotage");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'ev@essai.invalid', 'Évaluateur', 'Un'),
        ('agents', 'pilote@essai.invalid', 'Pilote', 'Ada'),
        ('agents', 'agent@essai.invalid', 'Agent', 'Sans droit'),
        ('usagers', 'demandeur@essai.invalid', 'Demandeur', 'Essai')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents') returning id`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${id.ev!}, ${r!.id}, '2026-01-01'), (${id.pilote!}, ${r!.id}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;

    // Un dossier déposé le 02/11, recevable le 05/11, accordé le 20/11.
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    const o = await ouvrirDossier(sql, { circuitCode: "essai", objet: "Produit fictif", demandeurId: id.demandeur!, dateDepot: "2026-11-02", compteId: id.ev! });
    numero = o.numero;
    const pas = (action: string, jour: string) => franchir(sql, { dossierId: o.id, action, compteId: id.ev!, jour, autoriser: () => true });
    await pas("recevable", "2026-11-05");
    await pas("accorder", "2026-11-20");

    // Établissements : un agréé, un dont la licence est échue, un fermé, un dont la licence est suspendue.
    const e = await sql<{ id: string; nom: string }[]>`
      insert into etablissement (nom, categorie, commune, departement, responsable_nom, statut) values
        ('Pharmacie du Port', 'officine', 'Cotonou', 'Littoral', 'Responsable Confidentiel', 'actif'),
        ('Pharmacie Ancienne', 'officine', 'Porto-Novo', 'Ouémé', null, 'actif'),
        ('Dépôt Fermé', 'depot', 'Parakou', 'Borgou', null, 'ferme'),
        ('Grossiste Suspendu', 'grossiste', 'Cotonou', 'Littoral', null, 'actif')
      returning id, nom`;
    const n = Object.fromEntries(e.map((x) => [x.nom, x.id]));
    await sql`
      insert into autorisation (type, numero, etablissement_id, statut, delivree_le, expire_le) values
        ('licence', 'LIC-001', ${n["Pharmacie du Port"]!}, 'valide', '2024-01-10', '2029-01-09'),
        ('licence', 'LIC-002', ${n["Pharmacie Ancienne"]!}, 'valide', '2021-06-01', '2026-05-31'),
        ('licence', 'LIC-003', ${n["Dépôt Fermé"]!}, 'valide', '2024-01-10', '2029-01-09'),
        ('agrement', 'AGR-004', ${n["Grossiste Suspendu"]!}, 'suspendue', '2024-01-10', '2029-01-09')`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("la vue publique ne montre que les établissements agréés à ce jour, sans responsable", async () => {
    expect(await nombreEtablissementsPublics(sql, JOUR)).toBe(1);
    expect(await nombreEtablissementsPublics(sql, "2026-05-01")).toBe(2); // la licence échue valait encore
    const l = await chercherEtablissements(sql, { q: "port", jour: JOUR });
    expect(l).toEqual([expect.objectContaining({ nom: "Pharmacie du Port", numero: "LIC-001", autorisation: "licence", commune: "Cotonou" })]);
    expect(JSON.stringify(l)).not.toContain("Confidentiel");
    const colonnes = await sql<{ column_name: string }[]>`
      select column_name from information_schema.columns where table_name = 'etablissements_publics'`;
    expect(colonnes.map((x) => x.column_name)).not.toContain("responsable_nom");
  });

  it("une preuve se verse sur un indicateur, interne, par qui en a le droit", async () => {
    const pilote = avec(c.pilote!, "pilotage.lire", "pilotage.preuves");
    const lecteur = avec(c.agent!, "pilotage.lire");
    const contenu = new TextEncoder().encode("%PDF-1.7\nProcédure de confiance réglementaire signée\n");
    const envoi = { objet: "indicateur_gbt" as const, numero: "GBT SR03.04", nom: "PO-RS-012.pdf", taille: contenu.length, libelle: "Procédure signée" };
    // Inconnu, sans droit de verser, ou usager : refusé.
    await expect(ouvrirEnvoi(ctx(pilote), { ...envoi, numero: "GBT SR99.99" })).rejects.toThrow(/Introuvable/);
    await expect(ouvrirEnvoi(ctx(lecteur), envoi)).rejects.toThrow();
    await expect(ouvrirEnvoi(ctx(c.demandeur!), envoi)).rejects.toThrow(/Introuvable/);
    // Une pièce d'indicateur partagée avec un tiers : la base la refuse aussi.
    const [ind] = await sql<{ id: string }[]>`select id from indicateur_gbt where code = 'SR03.04'`;
    await expect(sql`
      insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
      values ('indicateur_gbt', ${ind!.id}, 'Partagée', 'agents', 'dossier', ${id.pilote!})`).rejects.toThrow();

    const e = await ouvrirEnvoi(ctx(pilote), { ...envoi, visibilite: "dossier" });
    await recevoirMorceau(ctx(pilote), e.id, 0, contenu, sha(contenu));
    await finaliserEnvoi(ctx(pilote), e.id);
    const [p] = await sql<{ visibilite: string }[]>`select visibilite from piece where objet_type = 'indicateur_gbt'`;
    expect(p!.visibilite).toBe("interne"); // pas de choix : interne d'office

    const vues = await preuvesVersees(sql, lecteur, "SR03.04");
    expect(vues).toMatchObject({ peutVerser: false, pieces: [expect.objectContaining({ libelle: "Procédure signée" })] });
    expect(await preuvesVersees(sql, c.agent!, "SR03.04")).toMatchObject({ pieces: [] }); // sans pilotage : rien
    expect(await preuvesVersees(sql, pilote, "INCONNU")).toBeNull();
  });

  it("le constat GBT lit circuits, décisions, publics, pièces versées et rapports", async () => {
    const { trajets, contexte } = await donneesPilotage(sql, "Africa/Porto-Novo", MAINTENANT);
    expect(trajets.map((t) => t.numero)).toEqual([numero]);
    const k = await constatGbt(sql, { annee: 2026, jour: JOUR, trajets, contexte });
    expect(k).toMatchObject({
      procedures: { publiees: 1, fonctions: ["rs"] },
      decisions: 2,
      journal: { anomalies: 0 },
      publics: { etablissements: 1 },
      referentiels: { etablissements: 4 },
      versees: { "SR03.04": 1 },
      suivi: { fonctions: ["rs"] },
    });
    // SIRI instruit aussi par ses guichets propres (signalements, cas de vigilance), dans l'ordre de l'OMS.
    expect(k.fonctions).toEqual(["rs", "ri", "vl"]);
    expect(k.pieces.versions).toBe(1);
  });

  it("le relevé de l'offre compte les étapes inscrites au journal et les agents", async () => {
    const r = await releveOffre(sql, { per: { du: "2026-11-01", au: "2026-12-01" }, jour: JOUR, fuseau: "Africa/Porto-Novo", gbt: { prets: 0, total: 6 } });
    // Recevabilité et décision ; l'arrivée à l'étape finale n'est pas un acte de plus.
    expect(r.actes).toEqual({ realises: 2, inscrits: 2 });
    expect(r.agents).toEqual({ total: 2, actifs: 0 });
    expect(r.programme).toEqual({ annee: 2026, prevues: null, realisees: 0 });
    expect(r.suites).toEqual([]);
  });

  it("le rapport mensuel se produit, se journalise avec son empreinte et compte pour la preuve PERF", async () => {
    const pilote = avec(c.pilote!, "pilotage.lire");
    const annee = (j: Date) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Porto-Novo" }).format(j).slice(0, 4));
    const { trajets, contexte } = await donneesPilotage(sql, "Africa/Porto-Novo", MAINTENANT);
    const avant = (await constatGbt(sql, { annee: annee(new Date()), jour: JOUR, trajets, contexte })).suivi.rapports;

    const m = await produireRapport(sql, pilote, { nature: "mensuel", per: "mois:2026-11", pays: PAYS.bj, convertir, adresseIp: "10.0.0.1", maintenant: MAINTENANT });
    expect(m.nom).toMatch(/\.pdf$/);
    const html = recus.at(-1)!.html;
    expect(recus.at(-1)!.titre).toBe("Rapport mensuel de pilotage · Novembre 2026");
    expect(html).toContain("par Ada Pilote");
    expect(html).toContain("Indicateurs de suivi-évaluation");
    const [ev] = await sql<{ details: { sha256: string; periode: string; nature: string } }[]>`
      select details from evenement where action = 'export' and entite = 'rapport_pilotage' order by survenu_le desc limit 1`;
    expect(ev!.details).toMatchObject({ nature: "mensuel", periode: "mois:2026-11", sha256: sha(m.pdf) });

    // Une période à venir ou mal formée : le dernier mois terminé.
    await produireRapport(sql, pilote, { nature: "mensuel", per: "mois:2030-01", pays: PAYS.bj, convertir, adresseIp: null, maintenant: MAINTENANT });
    expect(recus.at(-1)!.titre).toBe("Rapport mensuel de pilotage · Novembre 2026");

    const apres = (await constatGbt(sql, { annee: annee(new Date()), jour: JOUR, trajets, contexte })).suivi.rapports;
    expect(apres).toBe(avant + 2);
  });

  it("le rapport de la tutelle ne nomme ni agent ni dossier", async () => {
    await produireRapport(sql, avec(c.pilote!, "pilotage.tutelle"), { nature: "trimestriel", per: null, pays: PAYS.bj, convertir, adresseIp: null, maintenant: MAINTENANT });
    const { html, titre } = recus.at(-1)!;
    expect(titre).toBe("Rapport trimestriel de la tutelle · T3 2026");
    expect(html).not.toContain("Pilote");
    expect(html).not.toContain(numero);
  });

  it("le dossier de preuves liste la pièce versée avec son empreinte ; un indicateur inconnu n'existe pas", async () => {
    const pilote = avec(c.pilote!, "pilotage.lire");
    expect(await produirePreuves(sql, pilote, { annee: 2026, code: "SR99.99", pays: PAYS.bj, convertir, adresseIp: null, maintenant: MAINTENANT })).toBeNull();
    const p = await produirePreuves(sql, pilote, { annee: 2026, code: "SR03.04", pays: PAYS.bj, convertir, adresseIp: null, maintenant: MAINTENANT });
    expect(p).not.toBeNull();
    const [v] = await sql<{ sha256: string }[]>`select v.sha256 from piece_version v join piece p on p.id = v.piece_id where p.objet_type = 'indicateur_gbt'`;
    const { html, titre } = recus.at(-1)!;
    expect(titre).toBe("Preuves GBT SR03.04 · 2026");
    expect(html).toContain("PO-RS-012.pdf");
    expect(html).toContain(v!.sha256);
    const [ev] = await sql<{ details: { indicateur: string; sha256: string } }[]>`
      select details from evenement where action = 'export' and entite = 'preuves_gbt' order by survenu_le desc limit 1`;
    expect(ev!.details).toMatchObject({ indicateur: "SR03.04", sha256: sha(p!.pdf) });
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
