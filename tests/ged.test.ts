import { createHash, randomBytes } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chargerCompte,
  peutDeposerSurDossier,
  peutTelechargerVersion,
  peutVersionnerPiece,
  peutVoirPiece,
  type Compte,
  type PorteeDossier,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { franchir, ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { analyserVersion, nettoyerEnvois } from "@/modules/ged/analyse";
import { lireReponse } from "@/modules/ged/antivirus";
import {
  etatEnvoi,
  finaliserEnvoi,
  ouvrirEnvoi,
  piecesDuDossier,
  preparerTelechargement,
  recevoirMorceau,
  type Contexte,
} from "@/modules/ged/pieces";
import { controlerAnnonce, controlerDebut, nettoyerNom, nomDeCle, TAILLE_MORCEAU, tailleAttendue } from "@/modules/ged/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Pièces (GED) : règles d'un dépôt, qui voit et complète quoi, envoi par
// morceaux reprenable, assemblage vérifié par empreinte, antivirus avant tout
// téléchargement, versions immuables, journal intact.

describe("règles d'un dépôt", () => {
  it("contrôle nom, taille et type annoncés", () => {
    expect(controlerAnnonce("", 10)).toMatchObject({ ok: false });
    expect(controlerAnnonce("a.pdf", 0)).toMatchObject({ ok: false });
    expect(controlerAnnonce("a.pdf", 2 * 1024 ** 3)).toMatchObject({ ok: false, message: expect.stringMatching(/1 Go/) });
    expect(controlerAnnonce("setup.exe", 10)).toMatchObject({ ok: false, message: expect.stringMatching(/pas accepté/) });
    expect(controlerAnnonce("C:\\docs\\Dossier AMM.PDF", 9 * 1024 * 1024)).toEqual({
      ok: true, mime: "application/pdf", nom: "Dossier AMM.PDF", nbMorceaux: 3,
    });
    expect(nettoyerNom("../../etc/passwd\u0000.txt")).toBe("passwd.txt");
    expect(nomDeCle("Module 3 — Qualité (v2).PDF")).toBe("module-3-qualite-v2.pdf");
    expect(nomDeCle("évaluation")).toBe("evaluation");
    expect(nomDeCle("— .pdf")).toBe("fichier.pdf");
  });
  it("découpe en morceaux de 4 Mio, le dernier plus court", () => {
    const t = 9 * 1024 * 1024;
    expect([0, 1, 2, 3].map((n) => tailleAttendue(t, n))).toEqual([TAILLE_MORCEAU, TAILLE_MORCEAU, 1024 * 1024, 0]);
  });
  it("refuse un fichier dont le début ne correspond pas à l'extension", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    expect(controlerDebut("a.pdf", enc("%PDF-1.7\n"))).toBe(true);
    expect(controlerDebut("a.pdf", enc("MZ\u0090\u0000"))).toBe(false); // exécutable renommé
    expect(controlerDebut("a.docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(controlerDebut("a.txt", new Uint8Array([0x41, 0x00, 0x42]))).toBe(false);
  });
  it("lit les réponses de l'antivirus", () => {
    expect(lireReponse("stream: OK\0")).toEqual({ saine: true });
    expect(lireReponse("stream: Eicar-Signature FOUND\0")).toEqual({ saine: false, signature: "Eicar-Signature" });
    expect(() => lireReponse("INSTREAM size limit exceeded. ERROR\0")).toThrow(/Antivirus/);
  });
});

describe("droits sur les pièces", () => {
  const compte = (id: string, espace: "agents" | "usagers", roles: string[] = []): Compte => ({
    id, pays: "bj", espace, courriel: `${id}@x.invalid`, nom: id, prenom: null, roles, supplee: [], droits: new Set(), profils: new Set(),
  });
  const d: PorteeDossier = { demandeur_id: "dem", statut: "en_cours", rolesCircuit: new Set(["evaluateur"]), intervenants: new Set() };
  const ev = compte("ev", "agents", ["evaluateur"]);
  const dem = compte("dem", "usagers");
  const autre = compte("autre", "usagers");
  const interne = { origine: "agents", visibilite: "interne", retiree: false } as const;
  const partagee = { origine: "usagers", visibilite: "dossier", retiree: false } as const;

  it("le demandeur ne voit pas les pièces internes ; un autre usager ne voit rien", () => {
    expect(peutVoirPiece(ev, d, interne)).toBe(true);
    expect(peutVoirPiece(dem, d, interne)).toBe(false);
    expect(peutVoirPiece(dem, d, partagee)).toBe(true);
    expect(peutVoirPiece(autre, d, partagee)).toBe(false);
  });
  it("seul le côté qui a déposé une pièce la complète, et pas sur un dossier clos", () => {
    expect(peutVersionnerPiece(dem, d, partagee)).toBe(true);
    expect(peutVersionnerPiece(ev, d, partagee)).toBe(false);
    expect(peutVersionnerPiece(ev, d, interne)).toBe(true);
    expect(peutVersionnerPiece(dem, d, { ...partagee, retiree: true })).toBe(false);
    expect(peutDeposerSurDossier(dem, { ...d, statut: "clos" })).toBe(false);
    expect(peutDeposerSurDossier(autre, d)).toBe(false);
  });
  it("un fichier se télécharge une fois déclaré sain", () => {
    expect(peutTelechargerVersion(dem, d, partagee, "en_attente")).toBe(false);
    expect(peutTelechargerVersion(dem, d, partagee, "infectee")).toBe(false);
    expect(peutTelechargerVersion(dem, d, partagee, "saine")).toBe(true);
    expect(peutTelechargerVersion(autre, d, partagee, "saine")).toBe(false);
  });
});

const S3 = process.env.ESSAI_S3_ENDPOINT;
const ANTIVIRUS = process.env.ESSAI_ANTIVIRUS;
const d = ESSAI_PG_URL && S3 ? describe : describe.skip;
const JOUR = "2027-01-05";
const sha = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");

d("pièces d'un dossier (base et stockage réels)", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let numero = "";
  let dossierId = "";
  const ctx = (k: string): Contexte => ({ sql, stockage: s3, compte: c[k]!, jour: JOUR });

  /** Envoie un fichier entier, morceau par morceau, et termine l'envoi. */
  async function deposer(k: string, nom: string, contenu: Uint8Array, o: { pieceId?: string; libelle?: string; visibilite?: "dossier" | "interne" } = {}) {
    const e = await ouvrirEnvoi(ctx(k), { numero, nom, taille: contenu.length, libelle: o.libelle ?? "Pièce d'essai", ...o });
    for (let n = 0; n < e.nbMorceaux; n++) {
      const m = contenu.subarray(n * e.tailleMorceau, (n + 1) * e.tailleMorceau);
      await recevoirMorceau(ctx(k), e.id, n, m, sha(m));
    }
    return finaliserEnvoi(ctx(k), e.id);
  }

  beforeAll(async () => {
    const admin = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await admin.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_ged");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'ev1@essai.invalid', 'Un', 'Évaluateur'),
        ('agents', 'ev2@essai.invalid', 'Deux', 'Évaluateur'),
        ('agents', 'inspecteur@essai.invalid', 'Inspecteur', 'Essai'),
        ('usagers', 'demandeur@essai.invalid', 'Demandeur', 'Essai'),
        ('usagers', 'autre@essai.invalid', 'Autre', 'Usager')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents') returning id`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${id.ev1!}, ${r!.id}, '2026-01-01'), (${id.ev2!}, ${r!.id}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    const o = await ouvrirDossier(sql, { circuitCode: "essai", objet: "Produit fictif", demandeurId: id.demandeur!, dateDepot: "2027-01-04", compteId: id.ev1! });
    numero = o.numero;
    dossierId = o.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  let pieceDemandeur = "";
  let v1 = "";
  const gros = new Uint8Array(9 * 1024 * 1024 + 123);

  it("contrôle chaque morceau et reprend un envoi interrompu", async () => {
    gros.set(new TextEncoder().encode("%PDF-1.7\n"));
    gros.set(randomBytes(gros.length - 9), 9);
    const e = await ouvrirEnvoi(ctx("demandeur"), { numero, nom: "Module 3.pdf", taille: gros.length, libelle: "Module 3 qualité", visibilite: "interne" });
    expect(e.nbMorceaux).toBe(3);
    const m0 = gros.subarray(0, TAILLE_MORCEAU);
    // Empreinte fausse, taille fausse, début d'un exécutable : refusés.
    await expect(recevoirMorceau(ctx("demandeur"), e.id, 0, m0, sha(gros.subarray(1, 10)))).rejects.toThrow(/altéré/);
    await expect(recevoirMorceau(ctx("demandeur"), e.id, 0, m0.subarray(1), sha(m0.subarray(1)))).rejects.toThrow(/inattendu/);
    const exe = new Uint8Array(m0);
    exe.set([0x4d, 0x5a]);
    await expect(recevoirMorceau(ctx("demandeur"), e.id, 0, exe, sha(exe))).rejects.toThrow(/extension/);
    // Un envoi n'existe que pour celui qui l'a ouvert.
    await expect(etatEnvoi(ctx("autre"), e.id)).rejects.toThrow(/Introuvable/);
    await expect(recevoirMorceau(ctx("ev1"), e.id, 0, m0, sha(m0))).rejects.toThrow(/Introuvable/);

    await recevoirMorceau(ctx("demandeur"), e.id, 0, m0, sha(m0));
    const m2 = gros.subarray(2 * TAILLE_MORCEAU);
    await recevoirMorceau(ctx("demandeur"), e.id, 2, m2, sha(m2));
    await expect(finaliserEnvoi(ctx("demandeur"), e.id)).rejects.toThrow(/pas arrivé en entier/);
    // Coupure : on reprend là où l'envoi s'est arrêté.
    expect((await etatEnvoi(ctx("demandeur"), e.id)).recus).toEqual([0, 2]);
    const m1 = gros.subarray(TAILLE_MORCEAU, 2 * TAILLE_MORCEAU);
    await recevoirMorceau(ctx("demandeur"), e.id, 1, m1, sha(m1));
    await recevoirMorceau(ctx("demandeur"), e.id, 1, m1, sha(m1)); // rejouable

    const v = await finaliserEnvoi(ctx("demandeur"), e.id);
    expect(v.numero).toBe(1);
    expect(await finaliserEnvoi(ctx("demandeur"), e.id)).toEqual(v); // rejouable aussi
    pieceDemandeur = v.pieceId;
    v1 = v.versionId;

    // Le fichier assemblé est exactement celui envoyé ; les morceaux sont effacés.
    const [ligne] = await sql<{ sha256: string; cle_stockage: string; taille: string; etat_analyse: string }[]>`
      select sha256, cle_stockage, taille, etat_analyse from piece_version where id = ${v1}`;
    expect(ligne!.sha256).toBe(sha(gros));
    expect(Number(ligne!.taille)).toBe(gros.length);
    expect(ligne!.etat_analyse).toBe("en_attente");
    expect(sha((await s3.lire(ligne!.cle_stockage))!)).toBe(sha(gros));
    expect(await s3.lire(`envois/${e.id}/0`)).toBeNull();
    // Le demandeur ne dépose que des pièces partagées ; les évaluateurs sont prévenus.
    const [p] = await sql<{ visibilite: string; origine: string }[]>`select visibilite, origine from piece where id = ${pieceDemandeur}`;
    expect(p).toEqual({ visibilite: "dossier", origine: "usagers" });
    const notifs = await sql<{ compte_id: string }[]>`select compte_id from notification where dossier_id = ${dossierId} and type = 'piece'`;
    expect(notifs.map((x) => x.compte_id).sort()).toEqual([id.ev1!, id.ev2!].sort());
  });

  it("fait renvoyer un morceau perdu dans le stockage, sans tout recommencer", async () => {
    const contenu = new Uint8Array([...new TextEncoder().encode("%PDF-1.7\n"), ...randomBytes(TAILLE_MORCEAU)]);
    const e = await ouvrirEnvoi(ctx("demandeur"), { numero, nom: "annexe.pdf", taille: contenu.length, libelle: "Annexe" });
    const morceaux = [contenu.subarray(0, TAILLE_MORCEAU), contenu.subarray(TAILLE_MORCEAU)];
    for (const [n, m] of morceaux.entries()) await recevoirMorceau(ctx("demandeur"), e.id, n, m, sha(m));
    await s3.supprimer(`envois/${e.id}/1`);
    await expect(finaliserEnvoi(ctx("demandeur"), e.id)).rejects.toThrow(/Reprendre l'envoi/);
    expect((await etatEnvoi(ctx("demandeur"), e.id)).recus).toEqual([0]);
    await recevoirMorceau(ctx("demandeur"), e.id, 1, morceaux[1]!, sha(morceaux[1]!));
    await expect(finaliserEnvoi(ctx("demandeur"), e.id)).resolves.toMatchObject({ numero: 1 });
  });

  it("montre à chacun ses pièces ; seul le côté déposant ajoute une version", async () => {
    const note = new TextEncoder().encode("Note interne d'évaluation.");
    await deposer("ev1", "note.txt", note, { libelle: "Note d'évaluation" });
    const f = (await chargerFiche(sql, numero))!;
    expect((await piecesDuDossier(sql, c.ev2!, f)).map((p) => p.libelle)).toEqual(["Module 3 qualité", "Annexe", "Note d'évaluation"]);
    expect((await piecesDuDossier(sql, c.demandeur!, f)).map((p) => p.libelle)).toEqual(["Module 3 qualité", "Annexe"]);
    await expect(ouvrirEnvoi(ctx("autre"), { numero, nom: "x.pdf", taille: 10, libelle: "Intrus" })).rejects.toThrow(/Introuvable/);
    await expect(ouvrirEnvoi(ctx("inspecteur"), { numero, nom: "x.pdf", taille: 10, libelle: "Intrus" })).rejects.toThrow(/Introuvable/);
    await expect(ouvrirEnvoi(ctx("ev1"), { numero, pieceId: pieceDemandeur, nom: "x.pdf", taille: 10 })).rejects.toThrow(/seul le demandeur/);

    const v2 = new Uint8Array([...new TextEncoder().encode("%PDF-1.7\n"), 1, 2, 3]);
    const v = await deposer("demandeur", "Module 3 v2.pdf", v2, { pieceId: pieceDemandeur });
    expect(v).toMatchObject({ pieceId: pieceDemandeur, numero: 2 });
    const [module3] = await piecesDuDossier(sql, c.demandeur!, f);
    expect(module3!.versions.map((x) => [x.numero, x.nom])).toEqual([[2, "Module 3 v2.pdf"], [1, "Module 3.pdf"]]);
  });

  it("ne laisse télécharger qu'après l'antivirus, et journalise chaque lecture", async () => {
    await expect(preparerTelechargement(ctx("demandeur"), v1)).rejects.toThrow(/en cours d'analyse/);
    expect(await analyserVersion(sql, s3, { sansAntivirus: false }, v1)).toBe("en_attente"); // pas d'antivirus : reste en attente
    expect(await analyserVersion(sql, s3, { sansAntivirus: true }, v1)).toBe("non_analysee");
    await expect(preparerTelechargement(ctx("autre"), v1)).rejects.toThrow(/Introuvable/);
    const { url } = await preparerTelechargement(ctx("demandeur"), v1);
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(sha(new Uint8Array(await r.arrayBuffer()))).toBe(sha(gros));
    const [j] = await sql<{ n: number }[]>`select count(*)::int as n from evenement where action = 'telechargement' and compte_id = ${id.demandeur!}`;
    expect(j!.n).toBe(1);
  });

  (ANTIVIRUS ? it : it.skip)("bloque un fichier infecté (EICAR) et laisse passer un fichier sain", async () => {
    // Fichier de test EICAR : inoffensif, reconnu par tous les antivirus.
    const eicar = new TextEncoder().encode("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
    const infecte = await deposer("demandeur", "eicar.txt", eicar, { libelle: "Fichier piégé" });
    const sain = await deposer("demandeur", "sain.txt", new TextEncoder().encode("Rien à signaler."), { libelle: "Fichier sain" });
    expect(await analyserVersion(sql, s3, { adresse: ANTIVIRUS }, infecte.versionId)).toBe("infectee");
    expect(await analyserVersion(sql, s3, { adresse: ANTIVIRUS }, sain.versionId)).toBe("saine");
    await expect(preparerTelechargement(ctx("ev1"), infecte.versionId)).rejects.toThrow(/bloqué/);
    await expect(preparerTelechargement(ctx("ev1"), sain.versionId)).resolves.toMatchObject({ numero });
    const [n] = await sql<{ compte_id: string }[]>`select compte_id from notification where type = 'piece_bloquee'`;
    expect(n!.compte_id).toBe(id.demandeur);
  });

  it("garde les versions immuables", async () => {
    await expect(sql`update piece_version set nom_fichier = 'autre.pdf' where id = ${v1}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update piece_version set etat_analyse = 'saine' where id = ${v1}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from piece_version where id = ${v1}`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`delete from piece where id = ${pieceDemandeur}`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update piece set libelle = 'Autre' where id = ${pieceDemandeur}`).rejects.toThrow(/ne se modifie pas/);
  });

  it("efface les envois abandonnés, refuse un dépôt sur un dossier clos, et le journal reste intact", async () => {
    const e = await ouvrirEnvoi(ctx("demandeur"), { numero, nom: "oubli.txt", taille: 5, libelle: "Envoi oublié" });
    await recevoirMorceau(ctx("demandeur"), e.id, 0, new TextEncoder().encode("oubli"), sha(new TextEncoder().encode("oubli")));
    await sql`update envoi set expire_le = now() - interval '1 minute' where id = ${e.id}`;
    expect(await nettoyerEnvois(sql, s3)).toBe(1);
    expect(await s3.lire(`envois/${e.id}/0`)).toBeNull();
    await expect(finaliserEnvoi(ctx("demandeur"), e.id)).rejects.toThrow(/expiré/);

    // Dossier mené jusqu'à la décision accordée : plus aucun dépôt.
    for (const action of ["recevable", "accorder"]) {
      await franchir(sql, { dossierId, action, compteId: id.ev1!, jour: JOUR, autoriser: () => true });
    }
    await expect(ouvrirEnvoi(ctx("demandeur"), { numero, nom: "tard.pdf", taille: 10, libelle: "Trop tard" })).rejects.toThrow(/clos/);
    await expect(ouvrirEnvoi(ctx("demandeur"), { numero, pieceId: pieceDemandeur, nom: "tard.pdf", taille: 10 })).rejects.toThrow(/clos/);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
