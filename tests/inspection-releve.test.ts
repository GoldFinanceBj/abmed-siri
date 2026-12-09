import { createHash, randomUUID } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutReleverMission, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { programmerMission, validerMission } from "@/modules/inspection/missions";
import { analyserFichierReleve, deposerFichier, missionsATerrain, paquetMission, releveDeMission, synchroniser, type Contexte } from "@/modules/inspection/releve";
import { decider, estJpeg, estPng, libelleConstat, schemaSynchronisation, statutProduit } from "@/modules/inspection/releve-regles";
import type { Parametre } from "@/modules/inspection/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Relevé de terrain : règles pures (conflits, statut d'un produit, contrôle
// de ce qu'envoie la tablette), puis le parcours sur base et stockage réels :
// préchargement, photos et signatures, synchronisation de deux tablettes avec
// un conflit tranché dans chaque sens, immuabilité, journal.

const contenu = { statut: "ecart" as const, gravite: "majeur" as const, commentaire: "Pas de relevé de température depuis 9 jours." };

describe("règles du relevé", () => {
  it("décide devant la version du serveur", () => {
    const serveur = { revision: 2, statut: "conforme" as const, gravite: null, commentaire: "" };
    expect(decider({ ...contenu, base: 0, resolution: null }, null)).toEqual({ quoi: "enregistrer", revision: 1 });
    expect(decider({ ...contenu, base: 2, resolution: null }, serveur)).toEqual({ quoi: "enregistrer", revision: 3 });
    expect(decider({ ...contenu, base: 1, resolution: null }, serveur)).toEqual({ quoi: "conflit", revision: 2 });
    // Même contenu des deux côtés : pas de conflit.
    expect(decider({ ...serveur, base: 0, resolution: null, commentaire: " " }, serveur)).toEqual({ quoi: "identique", revision: 2 });
    // Tranché : garder la sienne (sur la version vue), ou celle du serveur.
    expect(decider({ ...contenu, base: 2, resolution: "mienne" }, serveur)).toEqual({ quoi: "enregistrer", revision: 3 });
    expect(decider({ ...contenu, base: 2, resolution: "serveur" }, serveur)).toEqual({ quoi: "ecarter", revision: 2 });
    // Une saisie plus récente est arrivée depuis : on retranche.
    expect(decider({ ...contenu, base: 1, resolution: "serveur" }, serveur)).toEqual({ quoi: "conflit", revision: 2 });
    expect(decider({ ...contenu, base: 3, resolution: null }, serveur)).toMatchObject({ quoi: "refus" });
  });

  it("statut d'un produit d'après sa dernière AMM", () => {
    const jour = "2027-01-11";
    expect(statutProduit(null, jour)).toBe("non_autorise");
    expect(statutProduit({ statut: "valide", expire_le: "2030-01-01" }, jour)).toBe("homologue");
    expect(statutProduit({ statut: "valide", expire_le: "2027-01-10" }, jour)).toBe("expire");
    expect(statutProduit({ statut: "suspendue", expire_le: null }, jour)).toBe("suspendu");
    expect(statutProduit({ statut: "retiree", expire_le: null }, jour)).toBe("retire");
  });

  it("contrôle ce qu'envoie la tablette", () => {
    const etab = randomUUID();
    const k = { etablissement: etab, point: "affichage", base: 0, commentaire: "", saisi_le: "2027-01-11T09:12:00+01:00" };
    expect(schemaSynchronisation.safeParse({ constats: [{ ...k, statut: "ecart", gravite: null }] }).success).toBe(false);
    expect(schemaSynchronisation.safeParse({ constats: [{ ...k, statut: "conforme", gravite: "mineur" }] }).success).toBe(false);
    expect(schemaSynchronisation.safeParse({ constats: [{ ...k, statut: "ecart", gravite: "mineur" }] }).success).toBe(true);
    expect(schemaSynchronisation.safeParse({ constats: [{ ...k, saisi_le: "hier", statut: "conforme", gravite: null }] }).success).toBe(false);
    const j = { etablissement: etab, fait_le: "2027-01-11T08:30:00Z" };
    expect(schemaSynchronisation.safeParse({ jalons: [{ ...j, jalon: "visite", position: { latitude: 6.4, longitude: 2.4, precision: 12 } }] }).success).toBe(false);
    expect(schemaSynchronisation.safeParse({ jalons: [{ ...j, jalon: "ouverture", position: { latitude: 6.4, longitude: 2.4, precision: 12 } }] }).success).toBe(true);
    const s = { id: randomUUID(), etablissement: etab, objet: "cloture", nom: "Dr Fictif", qualite: "Pharmacien titulaire", signee_le: j.fait_le };
    expect(schemaSynchronisation.safeParse({ signatures: [{ ...s, refus: false, fichier: null }] }).success).toBe(false);
    expect(schemaSynchronisation.safeParse({ signatures: [{ ...s, refus: true, fichier: null, motif_refus: "Conteste les écarts." }] }).success).toBe(true);
    expect(libelleConstat("ecart", "critique")).toBe("Écart critique");
  });

  it("reconnaît les images", () => {
    expect(estJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(estJpeg(new TextEncoder().encode("%PDF-1.7"))).toBe(false);
    expect(estPng(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true);
  });
});

const S3 = process.env.ESSAI_S3_ENDPOINT;
const sha = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");
const jpeg = (graine: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, graine, 1, 2, 3, 0xff, 0xd9]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

describe.skipIf(!ESSAI_PG_URL || !S3)("relevé de terrain (base et stockage réels)", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  const JOUR = "2026-12-09";
  const P: Parametre = { ...structuredClone(PARAMETRE_EXEMPLE), photos_max: 2 };
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const ctx = (k: string): Contexte => ({ sql, stockage: s3, compte: c[k]!, jour: JOUR, adresseIp: "192.0.2.30" });
  const REF = "MIS 2027-T1-01";
  let etab = "";

  beforeAll(async () => {
    const admin = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await admin.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_inspection_releve");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'), (${r.directeur_inspection!}, 'inspection.valider')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'tanguy@essai.invalid', 'Sabi', 'Tanguy'), ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.tanguy!}, ${r.inspecteur!}, '2026-01-01'), (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, responsable_nom, responsable_qualite, niveau_risque)
      values ('Pharmacie Fictive du Marché', 'OFFICINE', 'Cotonou', 'Dr Fictif', 'Pharmacien titulaire', 'moyen') returning id`;
    etab = e!.id;
    await sql`insert into autorisation (type, numero, etablissement_id, statut, delivree_le) values ('licence', 'LIC-FICT-01', ${etab}, 'valide', '2020-01-01')`;
    const produits = await sql<{ id: string; nom: string }[]>`
      insert into produit (nom, forme) values ('Paracétamol Fictif 500 mg', 'comprimé'), ('Sirop Fictif retiré', 'sirop') returning id, nom`;
    const pid = Object.fromEntries(produits.map((p) => [p.nom, p.id]));
    await sql`insert into produit_substance (produit_id, rang, dci, dosage, unite) values (${pid["Paracétamol Fictif 500 mg"]!}, 1, 'paracétamol', 500, 'mg')`;
    await sql`insert into autorisation (type, numero, produit_id, statut, delivree_le, expire_le) values
      ('amm', 'AMM-FICT-001', ${pid["Paracétamol Fictif 500 mg"]!}, 'valide', '2022-01-01', '2032-01-01'),
      ('amm', 'AMM-FICT-002', ${pid["Sirop Fictif retiré"]!}, 'retiree', '2019-01-01', null)`;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    const qui = { compteId: id.koffi!, adresseIp: null };
    const m = await programmerMission(sql, qui, { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: "2027-01-11", fin: "2027-01-12", soumettre: true }, JOUR);
    expect(m).toMatchObject({ reference: REF, statut: "a_valider" });
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("ne relève que l'équipe, et sur une mission validée", async () => {
    expect(peutReleverMission(c.koffi!, [id.koffi!])).toBe(true);
    expect(peutReleverMission(c.herve!, [id.herve!])).toBe(false);
    await expect(paquetMission(ctx("koffi"), REF)).rejects.toThrow(/pas encore validée/);
    expect(await missionsATerrain(sql, c.koffi!, JOUR)).toEqual([]);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, REF, JOUR);
    await expect(paquetMission(ctx("tanguy"), REF)).rejects.toBeInstanceOf(Introuvable);
    await expect(paquetMission(ctx("herve"), REF)).rejects.toBeInstanceOf(Introuvable);
    expect((await missionsATerrain(sql, c.awa!, JOUR)).map((x) => [x.slug, x.etablissements.length])).toEqual([["2027-T1-01", 1]]);
  });

  it("précharge la fiche, l'historique, la grille et les produits", async () => {
    const p = await paquetMission(ctx("koffi"), REF);
    expect(p.mission).toMatchObject({ reference: REF, slug: "2027-T1-01", debut: "2027-01-11", parametre: 1 });
    expect(p.mission.equipe.map((x) => [x.nom, x.principal])).toEqual([["Koffi Dossou", true], ["Awa Tossou", false]]);
    expect(p.photosMax).toBe(2);
    const e = p.etablissements[0]!;
    expect(e).toMatchObject({ nom: "Pharmacie Fictive du Marché", responsable: { nom: "Dr Fictif", qualite: "Pharmacien titulaire" }, niveauRisque: "moyen" });
    expect(e.autorisations).toEqual([{ type: "licence", numero: "LIC-FICT-01", statut: "valide", expire_le: null }]);
    expect(e.grille!.map((x) => x.code)).toEqual(["pharmacien_titulaire", "registre_stupefiants", "thermosensibles", "preparations", "affichage"]);
    expect(e.releve).toEqual({ constats: {}, jalons: {}, photos: {}, signatures: 0, presences: [], documents: [] });
    expect(e.documentsProposes).toEqual(PARAMETRE_EXEMPLE.grilles.OFFICINE!.documents);
    expect(p.produits.map((x) => [x.nom, x.substances, x.amm?.statut])).toEqual([
      ["Paracétamol Fictif 500 mg", "paracétamol 500 mg", "valide"],
      ["Sirop Fictif retiré", "", "retiree"],
    ]);
  });

  it("reçoit photos et signatures, contrôlées et sans doublon", async () => {
    const photo = jpeg(1);
    const meta = { id: randomUUID(), etablissement: etab, nature: "photo", point: "thermosensibles", pris_le: "2027-01-11T09:40:00+01:00", sha256: sha(photo) };
    expect(await deposerFichier(ctx("koffi"), REF, meta, photo)).toEqual({ id: meta.id, deja: false });
    expect(await deposerFichier(ctx("koffi"), REF, meta, photo)).toEqual({ id: meta.id, deja: true });
    await expect(deposerFichier(ctx("koffi"), REF, { ...meta, sha256: sha(jpeg(9)) }, photo)).rejects.toThrow(/autre contenu/);
    const refus = (m: object, o: Uint8Array, motif: RegExp) => expect(deposerFichier(ctx("koffi"), REF, { ...meta, id: randomUUID(), ...m }, o)).rejects.toThrow(motif);
    await refus({ sha256: sha(png) }, png, /pas une photo JPEG/);
    await refus({ sha256: sha(jpeg(9)) }, jpeg(2), /ne correspond pas/);
    await refus({ point: "inconnu", sha256: sha(jpeg(3)) }, jpeg(3), /pas dans la grille/);
    await refus({ nature: "signature", sha256: sha(png) }, png, /ne se rattache pas/);
    await refus({ etablissement: randomUUID(), sha256: sha(jpeg(3)) }, jpeg(3), /pas dans la mission/);
    // Deux photos au plus par point (réglage de la mission).
    expect((await deposerFichier(ctx("awa"), REF, { ...meta, id: randomUUID(), sha256: sha(jpeg(4)) }, jpeg(4))).deja).toBe(false);
    await refus({ sha256: sha(jpeg(5)) }, jpeg(5), /2 photos au plus/);
    await expect(deposerFichier(ctx("tanguy"), REF, { ...meta, id: randomUUID() }, photo)).rejects.toBeInstanceOf(Introuvable);
    const [l] = await sql<{ cle_stockage: string; etat_analyse: string }[]>`select cle_stockage, etat_analyse from releve_fichier where id = ${meta.id}`;
    expect(sha((await s3.lire(l!.cle_stockage))!)).toBe(sha(photo));
    expect(await analyserFichierReleve(sql, s3, { sansAntivirus: false }, meta.id)).toBe("en_attente");
    expect(await analyserFichierReleve(sql, s3, { sansAntivirus: true }, meta.id)).toBe("non_analysee");
    await expect(sql`update releve_fichier set sha256 = ${sha(png)} where id = ${meta.id}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from releve_fichier`).rejects.toThrow(/ne s'efface pas/);
  });

  const k = (point: string, base: number, statut: "conforme" | "ecart" | "sans_objet", gravite: string | null, commentaire = "", resolution: string | null = null) => ({
    etablissement: etab,
    point,
    base,
    statut,
    gravite,
    commentaire,
    saisi_le: "2027-01-11T10:05:00+01:00",
    resolution,
  });

  it("synchronise deux tablettes ; le conflit se tranche dans un sens ou dans l'autre", async () => {
    // Tablette de Koffi : ouverture avec la position, deux constats.
    let b = await synchroniser(ctx("koffi"), REF, {
      jalons: [{ etablissement: etab, jalon: "ouverture", fait_le: "2027-01-11T08:30:00+01:00", position: { latitude: 6.36536, longitude: 2.41833, precision: 14.6 } }],
      constats: [k("affichage", 0, "conforme", null), k("thermosensibles", 0, "ecart", "majeur", "Pas de relevé de température depuis 9 jours.")],
    });
    expect(b).toMatchObject({ jalons: 1, conflits: 0, signatures: 0 });
    expect(b.constats.map((x) => [x.point, x.resultat, x.revision])).toEqual([["affichage", "enregistre", 1], ["thermosensibles", "enregistre", 1]]);

    // Tablette d'Awa, préchargée avant : même point, autre constat → conflit ; son ouverture plus tardive ne remplace pas la première.
    b = await synchroniser(ctx("awa"), REF, {
      jalons: [{ etablissement: etab, jalon: "ouverture", fait_le: "2027-01-11T08:45:00+01:00", position_refusee: true }],
      constats: [k("thermosensibles", 0, "ecart", "critique", "Vaccins à 14 °C."), k("affichage", 0, "conforme", null)],
    });
    expect(b.jalons).toBe(0);
    expect(b.constats.map((x) => [x.point, x.resultat, x.revision])).toEqual([["thermosensibles", "conflit", 1], ["affichage", "identique", 1]]);
    expect(b.constats[0]!.serveur).toMatchObject({ statut: "ecart", gravite: "majeur", saisi_par: "Koffi Dossou" });

    // Awa garde la sienne : révision 2, arbitrage noté.
    b = await synchroniser(ctx("awa"), REF, { constats: [k("thermosensibles", 1, "ecart", "critique", "Vaccins à 14 °C.", "mienne")] });
    expect(b.constats[0]).toMatchObject({ resultat: "enregistre", revision: 2 });

    // Koffi, resté sur la révision 1, modifie encore : conflit ; il garde celle du serveur, la sienne reste dans l'historique.
    b = await synchroniser(ctx("koffi"), REF, { constats: [k("thermosensibles", 1, "ecart", "majeur", "Relevés absents, enregistreur en panne.")] });
    expect(b.constats[0]).toMatchObject({ resultat: "conflit", revision: 2, serveur: { gravite: "critique", saisi_par: "Awa Tossou" } });
    b = await synchroniser(ctx("koffi"), REF, { constats: [k("thermosensibles", 2, "ecart", "majeur", "Relevés absents, enregistreur en panne.", "serveur")] });
    expect(b.constats[0]).toMatchObject({ resultat: "ecarte", revision: 2, serveur: { gravite: "critique" } });

    await expect(synchroniser(ctx("koffi"), REF, { constats: [k("affichage", 7, "conforme", null)] })).rejects.toThrow(/version que SIRI n'a pas/);
    await expect(synchroniser(ctx("koffi"), REF, { constats: [k("inconnu", 0, "conforme", null)] })).rejects.toThrow(/pas dans la grille/);
    await expect(synchroniser(ctx("koffi"), REF, { constats: [k("affichage", 1, "ecart", null)] })).rejects.toBeInstanceOf(ErreurMetier);

    const l = await sql<{ revision: number | null; gravite: string; arbitrage: string | null }[]>`
      select revision, gravite, arbitrage from constat where point = 'thermosensibles' order by recu_le, revision nulls last`;
    expect(l.map((x) => [x.revision, x.gravite, x.arbitrage])).toEqual([[1, "majeur", null], [2, "critique", "mienne"], [null, "majeur", "serveur"]]);
    await expect(sql`update constat set gravite = 'mineur'`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from visite_jalon`).rejects.toThrow(/ne s'efface pas/);
  });

  it("signature de l'inspecté à la clôture, ou son refus", async () => {
    const image = { id: randomUUID(), etablissement: etab, nature: "signature", point: null, pris_le: "2027-01-12T16:00:00+01:00", sha256: sha(png) };
    const sig = { id: randomUUID(), etablissement: etab, objet: "cloture", nom: "Dr Fictif", qualite: "Pharmacien titulaire", refus: false, fichier: image.id, signee_le: image.pris_le };
    await expect(synchroniser(ctx("koffi"), REF, { signatures: [sig] })).rejects.toThrow(/pas encore arrivée/);
    await deposerFichier(ctx("koffi"), REF, image, png);
    const refus = { ...sig, id: randomUUID(), nom: "M. Adjoint Fictif", qualite: "Pharmacien adjoint", refus: true, fichier: null, motif_refus: "Conteste l'écart critique.", signee_le: "2027-01-12T16:02:00+01:00" };
    const b = await synchroniser(ctx("koffi"), REF, {
      jalons: [{ etablissement: etab, jalon: "cloture", fait_le: "2027-01-12T16:05:00+01:00" }],
      signatures: [sig, refus],
    });
    expect([b.jalons, b.signatures]).toEqual([1, 2]);
    // Renvoyée par une tablette qui n'a pas eu la réponse : rien de doublé.
    expect((await synchroniser(ctx("koffi"), REF, { signatures: [sig] })).signatures).toBe(0);
  });

  it("le relevé se lit par établissement ; journal intact", async () => {
    const r = (await releveDeMission(sql, (await sql<{ id: string }[]>`select id from mission where reference = ${REF}`)[0]!.id)).get(etab)!;
    expect(r.constats.map((x) => [x.point, x.revision, x.gravite, x.saisi_par, x.ecartees]).sort()).toEqual([
      ["affichage", 1, null, "Koffi Dossou", 0],
      ["thermosensibles", 2, "critique", "Awa Tossou", 1],
    ]);
    expect(r.jalons.map((j) => [j.jalon, j.par, j.position?.latitude ?? null, j.refusee])).toEqual([
      ["ouverture", "Koffi Dossou", 6.36536, false],
      ["cloture", "Koffi Dossou", null, false],
    ]);
    expect(r.photos).toEqual([{ point: "thermosensibles", n: 2, enAttente: 1, bloquees: 0 }]);
    expect(r.signatures.map((s) => [s.nom, s.refus, s.motif])).toEqual([
      ["Dr Fictif", false, null],
      ["M. Adjoint Fictif", true, "Conteste l'écart critique."],
    ]);
    const p = await paquetMission(ctx("awa"), REF);
    expect(p.etablissements[0]!.releve).toMatchObject({ photos: { thermosensibles: 2 }, signatures: 2, constats: { thermosensibles: { revision: 2 } } });
    const gestes = await sql<{ action: string; geste: string | null }[]>`
      select action, details->>'geste' as geste from evenement where entite = 'mission' and action <> 'transition' order by id`;
    expect(gestes.filter((g) => g.geste).map((g) => g.geste)).toEqual([
      "prechargement", "synchronisation", "synchronisation", "synchronisation", "synchronisation", "synchronisation", "synchronisation", "prechargement",
    ]);
    expect(gestes.filter((g) => g.action === "depot_fichier")).toHaveLength(3);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
