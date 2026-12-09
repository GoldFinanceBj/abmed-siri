import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutEvaluerAlerte, peutLeverMesure, peutMaintenirMesure, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { publierCircuit } from "@/modules/circuits/moteur";
import { publierModele } from "@/modules/documents/documents";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { actionsEnAttente, actionsImmediates, evaluerAlerte, leverMesure, maintenirMesure, MODELE_PV, notifierMaintien, produireProcesVerbal, type ContexteMesures } from "@/modules/inspection/mesures";
import { controlerLevee, controlerMaintien, controlerNotificationMesure, decisionAvant, echeancesAlerte, pvIncomplet } from "@/modules/inspection/mesures-regles";
import { programmerMission, validerMission } from "@/modules/inspection/missions";
import { deposerFichier, paquetMission, releveDeMission, synchroniser, type Contexte } from "@/modules/inspection/releve";
import { schemaSynchronisation } from "@/modules/inspection/releve-regles";
import type { Parametre } from "@/modules/inspection/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Actions immédiates sur site (migration 0018) : règles pures (procès-verbal
// complet, échéances, dates des gestes), puis le parcours sur base et
// stockage réels — alerte et mesure synchronisées avec leur procès-verbal
// signé, numérotation, notifications, PDF, évaluation, maintien, levée,
// immuabilité et journal.

describe("règles des actions immédiates", () => {
  it("le procès-verbal porte une signature par signataire requis ; seul l'établissement peut refuser", () => {
    const i = { role: "inspecteur" as const, refus: false };
    const e = { role: "etablissement" as const, refus: false };
    const o = { role: "opj" as const, refus: false };
    expect(pvIncomplet(false, [i, e])).toBeNull();
    expect(pvIncomplet(false, [i, { ...e, refus: true }])).toBeNull();
    expect(pvIncomplet(false, [i])).toMatch(/représentant de l'établissement/);
    expect(pvIncomplet(false, [{ ...i, refus: true }, e])).toMatch(/seul le représentant/);
    expect(pvIncomplet(false, [i, e, o])).toMatch(/sans appui/);
    expect(pvIncomplet(true, [i, e])).toMatch(/officier de police judiciaire/);
    expect(pvIncomplet(true, [i, e, o])).toBeNull();
    expect(pvIncomplet(false, [i, i, e])).toMatch(/Deux signatures/);
  });

  it("échéances de l'alerte et de la décision sur une mesure", () => {
    const d = new Date("2027-01-11T09:30:00Z");
    expect(echeancesAlerte(d, { evaluation_heures: 24, information_dg_heures: 48 })).toEqual({
      evaluation: new Date("2027-01-12T09:30:00Z"),
      informationDg: new Date("2027-01-13T09:30:00Z"),
    });
    expect(decisionAvant("2027-01-11", 8)).toBe("2027-01-19");
  });

  it("dates du maintien, de sa notification et de la levée", () => {
    const m = { le: "2027-01-12", motif: "Risque confirmé par l'analyse.", levee_prevue: "" };
    expect(controlerMaintien(m, "2027-01-11", "2027-01-13")).toEqual({ ok: true, v: { ...m, levee_prevue: null } });
    expect(controlerMaintien({ ...m, le: "2027-01-10" }, "2027-01-11", "2027-01-13")).toMatchObject({ ok: false, erreur: /ne précède pas/ });
    expect(controlerMaintien({ ...m, le: "2027-01-14" }, "2027-01-11", "2027-01-13")).toMatchObject({ ok: false, erreur: /futur/ });
    expect(controlerMaintien({ ...m, levee_prevue: "2027-01-11" }, "2027-01-11", "2027-01-13")).toMatchObject({ ok: false, erreur: /suit la décision/ });
    expect(controlerMaintien({ ...m, motif: "x" }, "2027-01-11", "2027-01-13")).toMatchObject({ ok: false });
    expect(controlerNotificationMesure({ le: "2027-01-11", canal: "courrier" }, "2027-01-12", "2027-01-13")).toMatchObject({ ok: false, erreur: /suit la décision/ });
    expect(controlerNotificationMesure({ le: "2027-01-12", canal: "pigeon" }, "2027-01-12", "2027-01-13")).toMatchObject({ ok: false, erreur: /canal/ });
    const l = { le: "2027-01-13", verification_le: "2027-01-13", motif: "Produits détruits sous contrôle.", notifiee_le: "2027-01-13", canal: "main_propre" };
    expect(controlerLevee(l, "2027-01-12", "2027-01-11", "2027-01-13")).toMatchObject({ ok: true });
    expect(controlerLevee({ ...l, le: "2027-01-11" }, "2027-01-12", "2027-01-11", "2027-01-13")).toMatchObject({ ok: false, erreur: /décision de maintien/ });
    expect(controlerLevee({ ...l, verification_le: "2027-01-10" }, "2027-01-12", "2027-01-11", "2027-01-13")).toMatchObject({ ok: false, erreur: /vérification/ });
    expect(controlerLevee({ ...l, notifiee_le: "2027-01-12" }, "2027-01-12", "2027-01-11", "2027-01-13")).toMatchObject({ ok: false, erreur: /suit la levée/ });
  });

  it("la tablette envoie une mesure avec tout son procès-verbal", () => {
    const etab = randomUUID();
    const mesure = { id: randomUUID(), etablissement: etab, type: "quarantaine", objet: "Chambre froide n° 2", scelles: "", opj: false, prise_le: "2027-01-11T10:00:00+01:00" };
    const sig = (role: string, x: object = {}) => ({
      id: randomUUID(),
      etablissement: etab,
      objet: "mesure",
      mesure: mesure.id,
      role,
      nom: "Nom Fictif",
      qualite: "Qualité",
      refus: false,
      fichier: randomUUID(),
      signee_le: "2027-01-11T10:05:00+01:00",
      ...x,
    });
    const ok = schemaSynchronisation.safeParse({ mesures: [mesure], signatures: [sig("inspecteur"), sig("etablissement", { refus: true, fichier: null })] });
    expect(ok.success && ok.data.mesures[0]!.scelles).toBeNull();
    const premier = (x: unknown) => schemaSynchronisation.safeParse(x).error?.issues[0]?.message;
    expect(premier({ mesures: [mesure], signatures: [sig("inspecteur")] })).toMatch(/représentant de l'établissement/);
    expect(premier({ signatures: [sig("inspecteur")] })).toMatch(/part avec sa mesure/);
    expect(premier({ mesures: [mesure], signatures: [sig("inspecteur"), sig("etablissement", { etablissement: randomUUID() })] })).toMatch(/établissement de sa mesure/);
    // Une signature de clôture ne porte ni mesure ni rôle ; une signature de procès-verbal porte les deux.
    expect(premier({ signatures: [sig("inspecteur", { objet: "cloture" })] })).toBeDefined();
  });
});

const S3 = process.env.ESSAI_S3_ENDPOINT;
const sha = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");
const png = (graine: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, graine]);

describe.skipIf(!ESSAI_PG_URL || !S3)("actions immédiates sur site (base et stockage réels)", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  const JOUR_PROG = "2026-12-09";
  const SUR_SITE = "2027-01-11";
  const FUSEAU = "Africa/Porto-Novo";
  const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);
  const REF = "MIS 2027-T1-01";
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let etab = "";
  let missionId = "";
  const terrain = (k: string, jour = SUR_SITE, pv = true): Contexte => ({
    sql,
    stockage: s3,
    compte: c[k]!,
    jour,
    adresseIp: "192.0.2.51",
    fuseau: FUSEAU,
    ...(pv ? { pays: "bj" as const, origine: "https://siri.essai.invalid" } : {}),
  });
  const direction = (k: string, jour: string): ContexteMesures => ({ sql, compte: c[k]!, jour, fuseau: FUSEAU, adresseIp: "192.0.2.52", pays: "bj", origine: "https://siri.essai.invalid" });
  const notifications = async (k: string, type: string) =>
    (await sql<{ titre: string }[]>`select titre from notification where compte_id = ${id[k]!} and type = ${type} order by cree_le, titre`).map((x) => x.titre);

  /** Une image de signature déposée par la tablette, comme avant la synchronisation. */
  const image = async (graine: number) => {
    const o = png(graine);
    const f = { id: randomUUID(), etablissement: etab, nature: "signature", point: null, pris_le: `${SUR_SITE}T10:04:00+01:00`, sha256: sha(o) };
    await deposerFichier(terrain("koffi"), REF, f, o);
    return f.id;
  };
  const signature = (mesure: string, role: "inspecteur" | "etablissement" | "opj", fichier: string | null, x: object = {}) => ({
    id: randomUUID(),
    etablissement: etab,
    objet: "mesure" as const,
    mesure,
    role,
    nom: role === "inspecteur" ? "Koffi Dossou" : role === "opj" ? "Lt Fictif" : "Dr Fictif",
    qualite: role === "inspecteur" ? "Inspecteur" : role === "opj" ? "Officier de police judiciaire" : "Pharmacien titulaire",
    refus: fichier === null,
    motif_refus: fichier === null ? "Conteste la mesure." : null,
    fichier,
    signee_le: `${SUR_SITE}T10:05:00+01:00`,
    ...x,
  });
  const mesureDe = (x: object = {}) => ({
    id: randomUUID(),
    etablissement: etab,
    type: "quarantaine" as const,
    objet: "Antipaludiques non autorisés, 3 cartons",
    scelles: "S-0412 à S-0415",
    opj: false,
    prise_le: `${SUR_SITE}T10:00:00+01:00`,
    ...x,
  });

  beforeAll(async () => {
    const admin = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await admin.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_inspection_mesures");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'),
        ('directeur_general', 'Directeur général', 'signataire', 'agents'), ('comptable', 'Comptable', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.directeur_inspection!}, 'inspection.valider'), (${r.directeur_general!}, 'inspection.signer'), (${r.comptable!}, 'dossiers.lire')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'), ('agents', 'dg@essai.invalid', 'Houngbo', 'Marie'),
        ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01'), (${id.dg!}, ${r.directeur_general!}, '2026-01-01'),
      (${id.paul!}, ${r.comptable!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, SUR_SITE))!;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, responsable_nom, responsable_qualite, niveau_risque)
      values ('Dépôt Fictif de Kandi', 'OFFICINE', 'Kandi', 'Dr Fictif', 'Pharmacien titulaire', 'eleve') returning id`;
    etab = e!.id;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    const m = await programmerMission(sql, { compteId: id.koffi!, adresseIp: null }, { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: SUR_SITE, fin: "2027-01-12", soumettre: true }, JOUR_PROG);
    expect(m.reference).toBe(REF);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, REF, JOUR_PROG);
    missionId = (await sql<{ id: string }[]>`select id from mission where reference = ${REF}`)[0]!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : l'inspecteur alerte et prend la mesure ; la direction évalue ; le directeur général maintient", () => {
    expect([peutEvaluerAlerte(c.herve!), peutEvaluerAlerte(c.dg!), peutEvaluerAlerte(c.koffi!)]).toEqual([true, false, false]);
    expect([peutMaintenirMesure(c.dg!), peutMaintenirMesure(c.herve!)]).toEqual([true, false]);
    expect([peutLeverMesure(c.dg!), peutLeverMesure(c.herve!), peutLeverMesure(c.koffi!)]).toEqual([true, true, false]);
  });

  it("refuse une mesure sans procès-verbal complet, et une heure de tablette hors de la mission", async () => {
    const m = mesureDe();
    const f = await image(1);
    await expect(synchroniser(terrain("koffi"), REF, { mesures: [m], signatures: [signature(m.id, "inspecteur", f)] })).rejects.toThrow(/représentant de l'établissement/);
    const alerte = { id: randomUUID(), etablissement: etab, type: "produit_nocif", description: "Flacons sans étiquette", donnee_le: "2026-11-02T10:00:00+01:00" };
    await expect(synchroniser(terrain("koffi"), REF, { alertes: [alerte] })).rejects.toThrow(/hors de la mission/);
    // Hors de l'équipe, la mission n'existe pas.
    await expect(synchroniser(terrain("herve"), REF, { alertes: [{ ...alerte, donnee_le: `${SUR_SITE}T09:00:00+01:00` }] })).rejects.toBeInstanceOf(Introuvable);
    expect((await sql`select 1 from alerte_risque union all select 1 from mesure_conservatoire`).length).toBe(0);
  });

  it("même avec la clé serveur, une mesure sans procès-verbal signé est refusée à la validation", async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx`
          insert into mesure_conservatoire (id, numero, mission_id, etablissement_id, type, objet, opj, prise_le, prise_par, decision_avant)
          values (${randomUUID()}, 'MC 2027-900', ${missionId}, ${etab}, 'scelles', 'Armoire n° 1', false, now(), ${id.koffi!}, '2027-01-19')`;
      }),
    ).rejects.toThrow(/signature de l'inspecteur manquante/);
  });

  let alerteId = "";
  let mc1 = "";
  let mc2 = "";

  it("synchronise une alerte et une mesure avec son procès-verbal : numérotée, notifiée, PDF demandé", async () => {
    const alerte = { id: randomUUID(), etablissement: etab, type: "produit_falsifie", description: "Boîtes sans numéro de lot, emballage photocopié.", donnee_le: `${SUR_SITE}T09:30:00+01:00` };
    const m = mesureDe();
    const charge = { alertes: [alerte], mesures: [m], signatures: [signature(m.id, "inspecteur", await image(2)), signature(m.id, "etablissement", null)] };
    // Sans modèle publié : la mesure s'inscrit, le PDF attend.
    const avant = await synchroniser(terrain("koffi"), REF, charge);
    expect(avant).toMatchObject({ alertes: 1, mesures: 1, signatures: 2, documents: [] });
    // Un envoi repris ne crée pas de doublon.
    expect(await synchroniser(terrain("koffi"), REF, charge)).toMatchObject({ alertes: 0, mesures: 0, signatures: 0, documents: [] });
    alerteId = alerte.id;
    mc1 = m.id;
    const [x] = await sql<{ numero: string; decision_avant: string; document_id: string | null }[]>`select numero, decision_avant, document_id from mesure_conservatoire where id = ${m.id}`;
    expect(x).toEqual({ numero: "MC 2027-001", decision_avant: ajouterJours(SUR_SITE, P.mesure_decision_jours), document_id: null });
    // La direction et le directeur général sont prévenus ; pas l'inspecteur.
    for (const k of ["herve", "dg"]) {
      expect(await notifications(k, "risque_immediat")).toEqual([expect.stringMatching(/^Risque immédiat \(produit falsifié\) : Dépôt Fictif de Kandi · /)]);
      expect(await notifications(k, "mesure_conservatoire")).toEqual([expect.stringMatching(/^Mise en quarantaine \(MC 2027-001\) : Dépôt Fictif de Kandi · /)]);
    }
    expect(await notifications("koffi", "risque_immediat")).toEqual([]);
    // Le PDF se produit ensuite, une fois le modèle publié.
    await expect(produireProcesVerbal(direction("koffi", SUR_SITE), m.id)).rejects.toBeInstanceOf(Introuvable);
    await expect(produireProcesVerbal(direction("herve", SUR_SITE), m.id)).rejects.toThrow(/Modèle de document manquant \(inspection_pv\)/);
    await publierModele(sql, { code: MODELE_PV, libelle: "Procès-verbal de mesure conservatoire", fonction: "ri", visibilite: "dossier", gabarit: readFileSync("infra/modeles/inspection_pv.html", "utf8"), compteId: null });
    const { documents } = await produireProcesVerbal(direction("herve", SUR_SITE), m.id);
    expect(documents).toHaveLength(1);
    await expect(produireProcesVerbal(direction("herve", SUR_SITE), m.id)).rejects.toThrow(/déjà produit/);
    const [d] = await sql<{ donnees: Record<string, string> }[]>`select donnees from document where id = ${documents[0]!}`;
    const v = (d!.donnees as unknown as { valeurs: Record<string, string> }).valeurs;
    expect(v).toMatchObject({ "mesure.numero": "MC 2027-001", "mesure.type": "Mise en quarantaine", "mesure.scelles": "S-0412 à S-0415", "mesure.decision_avant": "19/01/2027", "inspection.reference": REF });
    expect(v["mesure.signatures"]).toBe(
      "Inspecteur : Koffi Dossou (Inspecteur), signé à 10:05\nReprésentant de l'établissement : Dr Fictif (Pharmacien titulaire), a refusé de signer à 10:05 — motif : Conteste la mesure.",
    );
  });

  it("avec l'appui d'un officier de police judiciaire, il signe aussi ; le PDF est demandé à la synchronisation", async () => {
    const m = mesureDe({ type: "scelles", objet: "Armoire des stupéfiants", scelles: "", opj: true });
    const sans = { mesures: [m], signatures: [signature(m.id, "inspecteur", await image(3)), signature(m.id, "etablissement", await image(4))] };
    await expect(synchroniser(terrain("koffi"), REF, sans)).rejects.toThrow(/officier de police judiciaire/);
    const r = await synchroniser(terrain("koffi"), REF, { ...sans, signatures: [...sans.signatures, signature(m.id, "opj", await image(5))] });
    expect(r).toMatchObject({ mesures: 1, signatures: 3 });
    expect(r.documents).toHaveLength(1);
    mc2 = m.id;
    const [x] = await sql<{ numero: string; scelles: string | null; document_id: string }[]>`select numero, scelles, document_id from mesure_conservatoire where id = ${m.id}`;
    expect(x).toEqual({ numero: "MC 2027-002", scelles: null, document_id: r.documents[0] });
  });

  it("la direction évalue l'alerte et en informe le directeur général", async () => {
    await expect(evaluerAlerte(direction("koffi", SUR_SITE), alerteId, { evaluation: "Risque avéré." })).rejects.toBeInstanceOf(Introuvable);
    await expect(evaluerAlerte(direction("herve", SUR_SITE), alerteId, { evaluation: "x" })).rejects.toBeInstanceOf(ErreurMetier);
    await evaluerAlerte(direction("herve", SUR_SITE), alerteId, { evaluation: "Falsification probable : prélèvement et analyse à l'ANCQ ; quarantaine maintenue." });
    await expect(evaluerAlerte(direction("herve", SUR_SITE), alerteId, { evaluation: "Encore." })).rejects.toThrow(/déjà évaluée/);
    expect(await notifications("dg", "risque_immediat")).toContainEqual(expect.stringMatching(/^Alerte évaluée par Hervé Agossou : Dépôt Fictif de Kandi/));
    // Ni la base ni la clé serveur ne la récrivent.
    await expect(sql`update alerte_risque set evaluation = 'Autre' where id = ${alerteId}`).rejects.toThrow(/déjà inscrite/);
    await expect(sql`delete from alerte_risque where id = ${alerteId}`).rejects.toThrow(/ne s'efface pas/);
  });

  it("le directeur général maintient la mesure ; le maintien est notifié ; la levée est datée et notifiée", async () => {
    const jour = "2027-01-13";
    await expect(maintenirMesure(direction("herve", jour), mc1, {})).rejects.toBeInstanceOf(Introuvable);
    await expect(maintenirMesure(direction("dg", jour), mc1, { le: "2027-01-10", motif: "Risque confirmé." })).rejects.toThrow(/ne précède pas la mesure/);
    await maintenirMesure(direction("dg", jour), mc1, { le: "2027-01-12", motif: "Falsification probable, analyse en cours.", levee_prevue: "" });
    await expect(maintenirMesure(direction("dg", jour), mc1, { le: "2027-01-12", motif: "Encore une fois." })).rejects.toThrow(/déjà inscrit/);
    await expect(notifierMaintien(direction("koffi", jour), mc1, {})).rejects.toBeInstanceOf(Introuvable);
    await expect(notifierMaintien(direction("herve", jour), mc1, { le: "2027-01-11", canal: "courrier" })).rejects.toThrow(/suit la décision/);
    await notifierMaintien(direction("herve", jour), mc1, { le: "2027-01-13", canal: "main_propre" });
    await expect(notifierMaintien(direction("herve", jour), mc1, { le: "2027-01-13", canal: "courrier" })).rejects.toThrow(/déjà notifié/);

    const levee = { le: "2027-01-13", verification_le: "2027-01-13", motif: "Produits détruits sous contrôle de l'inspection.", notifiee_le: "2027-01-13", canal: "courrier" };
    await expect(leverMesure(direction("herve", jour), mc1, { ...levee, le: "2027-01-11" })).rejects.toThrow(/décision de maintien/);
    await leverMesure(direction("herve", jour), mc1, levee);
    await expect(leverMesure(direction("dg", jour), mc1, levee)).rejects.toThrow(/déjà levée/);
    await expect(maintenirMesure(direction("dg", jour), mc2, { le: "2027-01-10", motif: "Avant la mesure." })).rejects.toThrow(/ne précède pas/);
    // Levée sans maintien : directement après la mesure.
    await leverMesure(direction("dg", jour), mc2, { ...levee, verification_le: "", motif: "Stupéfiants inventoriés, registre à jour." });

    // Immuable : ni la base ni la clé serveur ne récrivent une mesure.
    await expect(sql`update mesure_conservatoire set motif_levee = 'Autre motif' where id = ${mc1}`).rejects.toThrow(/déjà inscrite/);
    await expect(sql`update mesure_conservatoire set objet = 'Autre objet' where id = ${mc1}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from mesure_conservatoire where id = ${mc1}`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`delete from visite_signature where mesure_id = ${mc1}`).rejects.toThrow();
  });

  it("Décisions et suites lit les alertes et les mesures ; journal intact", async () => {
    await expect(actionsImmediates(sql, c.paul!, FUSEAU)).rejects.toBeInstanceOf(Introuvable);
    const { alertes, mesures } = await actionsImmediates(sql, c.herve!, FUSEAU);
    expect(alertes).toHaveLength(1);
    expect(alertes[0]).toMatchObject({ type: "produit_falsifie", donneePar: "Koffi Dossou", evaluee: { par: "Hervé Agossou" } });
    expect(alertes[0]!.echeances.evaluation).toEqual(new Date("2027-01-12T08:30:00Z"));
    expect(mesures.map((m) => [m.numero, m.etat, m.jourMesure, m.signatures.map((g) => [g.role, g.refus])])).toEqual([
      ["MC 2027-001", "levee", SUR_SITE, [["inspecteur", false], ["etablissement", true]]],
      ["MC 2027-002", "levee", SUR_SITE, [["inspecteur", false], ["etablissement", false], ["opj", false]]],
    ]);
    expect(mesures[0]).toMatchObject({
      maintien: { le: "2027-01-12", par: "Marie Houngbo", notifiee: { le: "2027-01-13", canal: "main_propre" } },
      levee: { le: "2027-01-13", par: "Hervé Agossou", verification: "2027-01-13", notifiee: { le: "2027-01-13", canal: "courrier" } },
      document: { etat: "en_preparation" },
    });
    expect(await actionsEnAttente(sql)).toEqual({ alertes: 0, mesures: 0 });
    // Les signatures des procès-verbaux ne passent pas pour la signature de clôture.
    expect((await releveDeMission(sql, missionId)).get(etab)?.signatures ?? []).toEqual([]);
    expect((await paquetMission(terrain("koffi"), REF)).etablissements[0]!.releve.signatures).toBe(0);
    const operations = await sql<{ op: string }[]>`
      select coalesce(details->>'operation', details->>'geste') as op from evenement where entite = 'mission' and entite_id = ${missionId} order by id`;
    expect(operations.map((x) => x.op)).toEqual(
      expect.arrayContaining(["synchronisation", "pv_produit", "alerte_evaluee", "mesure_maintenue", "maintien_notifie", "mesure_levee"]),
    );
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
