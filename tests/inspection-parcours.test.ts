import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { franchir, publierCircuit } from "@/modules/circuits/moteur";
import { publierModele } from "@/modules/documents/documents";
import { deciderSuivi, inspectionsCloses, notifierDecision, preparerCertificat, signerDecision } from "@/modules/inspection/decisions";
import { MODELES_DECISIONS } from "@/modules/inspection/decisions-regles";
import { ficheInspection, notesRisque } from "@/modules/inspection/etablissement";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { candidats, ficheMission, preparation, programmerMission, validerMission } from "@/modules/inspection/missions";
import { genererOrdreMission, MODELE_ORDRE, ordreCourant, ordresDeMission, signerOrdreMission } from "@/modules/inspection/ordre-mission";
import { aProgrammer } from "@/modules/inspection/programmation";
import { enregistrerProgramme, ouvrirProgramme, programmeDe, signerProgramme, soumettreProgramme, viserProgramme } from "@/modules/inspection/programme";
import {
  approuverRapport,
  constatsAVerser,
  enregistrerRapport,
  ficheRapport,
  ouvrirRapport,
  relireRapport,
  remettrePreliminaire,
  soumettreRapport,
  verserConstat,
} from "@/modules/inspection/rapport";
import type { Parametre } from "@/modules/inspection/regles";
import { deposerFichier, paquetMission, releveDeMission, synchroniser } from "@/modules/inspection/releve";
import {
  attesterSignature,
  cloturerInspection,
  donnerAvis,
  envoyerTransmission,
  ficheSuites,
  preparerCloture,
  preparerTransmission,
  saisirReponse,
  terminerEvaluation,
} from "@/modules/inspection/suites";
import { ajouterMois, MODELES_SUITES } from "@/modules/inspection/suites-regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Critère de sortie du lot 2 : une mission ABMed jouée de bout en bout, dont
// un relevé hors réseau synchronisé avec un conflit tranché. Un seul fil, sur
// base et stockage réels, avec les modèles de documents du dépôt :
//
//   programme annuel signé → établissements à programmer → mission programmée
//   et validée → ordre de mission signé → deux tablettes préchargées, relevé
//   hors réseau (présences, documents demandés, constats, photo, clôture
//   signée) → synchronisation, conflit tranché sur la seconde tablette →
//   rapports versés du relevé, discutés, soumis, relus, approuvés → lettre de
//   transmission signée, rapport diffusé → plan d'actions reçu, évalué,
//   accepté → clôture signée → décisions : certificat signé et notifié pour
//   l'un, inspection de suivi pour l'autre, programmée en contre-visite →
//   fiche d'inspection et note de risque calculée → journal intact.
//
// Le calendrier part d'aujourd'hui : les signatures se datent entre la
// préparation du document (horloge de la base) et le jour du geste.

const S3 = process.env.ESSAI_S3_ENDPOINT;
const FUSEAU = "Africa/Porto-Novo";
const T0 = aujourdhui(new Date(), FUSEAU);
const semaine = (j: string) => new Date(`${j}T12:00:00Z`).getUTCDay();
/** Premier lundi au moins quatre semaines après aujourd'hui : la mission. */
const D = (() => {
  let d = ajouterJours(T0, 28);
  while (semaine(d) !== 1) d = ajouterJours(d, 1);
  return d;
})();
const J = (n: number) => ajouterJours(D, n);
const H = (n: number, heure: string) => `${J(n)}T${heure}:00+01:00`;
const ouvre = (j: string) => {
  let d = j;
  while (semaine(d) === 0 || semaine(d) === 6) d = ajouterJours(d, 1);
  return d;
};
const ANNEE = Number(D.slice(0, 4));

const sha = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");
const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 1, 2, 3, 0xff, 0xd9]);
const trace = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

// Des poids aux écarts, pour que la note de risque bouge avec le rapport.
const P: Parametre = { ...structuredClone(PARAMETRE_EXEMPLE), risque: { ...PARAMETRE_EXEMPLE.risque, poids_critique: 1.5, poids_majeur: 0.5 } };

describe.skipIf(!ESSAI_PG_URL || !S3)("critère de sortie du lot 2 : une mission jouée de bout en bout", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const qui = (k: string) => ({ compteId: id[k]!, adresseIp: "192.0.2.80" });
  const ctx = (k: string, jour: string) => ({ sql, stockage: s3, compte: c[k]!, jour, fuseau: FUSEAU, adresseIp: "192.0.2.80", pays: "bj" as const, origine: "https://siri.essai.invalid" });
  // A : l'officine du conflit (écarts, plan d'actions, suivi) ; B : le dépôt conforme (certificat).
  const etab = { A: "", B: "" };
  const rapport = { A: "", B: "" };
  let REF = "";
  let missionId = "";

  beforeAll(async () => {
    const admin = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await admin.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_inspection_parcours");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'), ('directeur_general', 'Directeur général', 'signataire', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.chef_service!}, 'inspection.relire'), (${r.directeur_inspection!}, 'inspection.valider'),
      (${r.directeur_general!}, 'inspection.lire'), (${r.directeur_general!}, 'inspection.signer')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'chantal@essai.invalid', 'Hounkpè', 'Chantal'), ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'),
        ('agents', 'marie@essai.invalid', 'Houngbo', 'Marie')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.chantal!}, ${r.chef_service!}, '2026-01-01'), (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01'),
      (${id.marie!}, ${r.directeur_general!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, T0))!;
    const e = await sql<{ id: string; nom: string }[]>`
      insert into etablissement (nom, categorie, adresse, commune, responsable_nom, responsable_qualite, niveau_risque) values
        ('Pharmacie Fictive de l''Étoile', 'OFFICINE', 'Lot 00, quartier fictif', 'Cotonou', 'Dr Fictif Hounkpè', 'Pharmacien titulaire', 'moyen'),
        ('Dépôt Fictif du Littoral', 'DEPOT', 'Carrefour fictif', 'Ouidah', 'M. Fictif Adjovi', 'Gérant', 'faible')
      returning id, nom`;
    etab.A = e.find((x) => x.nom.startsWith("Pharmacie"))!.id;
    etab.B = e.find((x) => x.nom.startsWith("Dépôt"))!.id;
    await sql`insert into autorisation (type, numero, etablissement_id, statut, delivree_le) values
      ('licence', 'LIC-FICT-10', ${etab.A}, 'valide', '2020-01-01'), ('licence', 'LIC-FICT-11', ${etab.B}, 'valide', '2021-01-01')`;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    // Les modèles livrés avec le dépôt, tels que l'ABMed les publiera.
    for (const code of [MODELE_ORDRE, ...Object.values(MODELES_SUITES), ...Object.values(MODELES_DECISIONS)]) {
      await publierModele(sql, { code, libelle: code, fonction: "ri", visibilite: code === MODELE_ORDRE ? "interne" : "dossier", gabarit: readFileSync(`infra/modeles/${code}.html`, "utf8"), compteId: null });
    }
  });

  afterAll(async () => {
    await sql?.end();
  });

  /** Où en est le dossier de la mission : il suit le travail, sans bouton (déclencheurs du circuit). */
  const ouEnEst = async () => {
    const [d] = await sql<{ etape_code: string; statut: string }[]>`select d.etape_code, d.statut from dossier d join mission m on m.dossier_id = d.id where m.id = ${missionId}`;
    return [d!.etape_code, d!.statut];
  };

  it("programme annuel signé, puis la mission programmée, validée, son ordre signé", async () => {
    expect(await ouvrirProgramme(sql, qui("koffi"), ANNEE)).toBe(1);
    await enregistrerProgramme(sql, qui("koffi"), ANNEE, 1, { objectifs: "Officines et dépôts du littoral en priorité.", equipes: "Sud : binôme Dossou–Tossou.", prevus: [12, 10, 10, 8] });
    await soumettreProgramme(sql, qui("koffi"), ANNEE, 1);
    await viserProgramme(sql, qui("herve"), ANNEE, 1);
    await signerProgramme(sql, qui("marie"), ANNEE, 1);
    expect((await programmeDe(sql, ANNEE)).signe).toMatchObject({ version: 1, statut: "valide", vise_par: "Hervé Agossou", signe_par: "Marie Houngbo" });

    // Jamais inspectés : les deux établissements sont à programmer, le plus risqué d'abord.
    const l = aProgrammer(P, await candidats(sql, T0), T0);
    expect(l.map((x) => x.id)).toEqual([etab.A, etab.B]);

    const m = await programmerMission(sql, qui("koffi"), { etablissements: [etab.A, etab.B], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: J(0), fin: J(1), soumettre: true }, T0);
    expect(m.statut).toBe("a_valider");
    REF = m.reference;
    await validerMission(sql, qui("herve"), REF, T0);
    missionId = (await sql<{ id: string }[]>`select id from mission where reference = ${REF}`)[0]!.id;

    await genererOrdreMission(ctx("koffi", T0), REF);
    const ordre = ordreCourant(await ordresDeMission(sql, missionId))!;
    await signerOrdreMission(ctx("marie", T0), ordre.id, { le: T0 });
    const f = (await ficheMission(sql, REF))!;
    expect(f.statut).toBe("validee");
    expect(preparation(f).points.find((x) => x.code === "ordre_mission")).toMatchObject({ fait: true, faitPar: "Marie Houngbo" });

    // Le dossier de la mission attend le terrain ; personne ne le fait avancer à la main.
    expect(await ouEnEst()).toEqual(["preparation", "en_cours"]);
    const dossierId = (await sql<{ dossier_id: string }[]>`select dossier_id from mission where id = ${missionId}`)[0]!.dossier_id;
    await expect(franchir(sql, { dossierId, action: "partir", compteId: id.koffi!, jour: T0, autoriser: () => true })).rejects.toThrow("avance d'elle-même");
  });

  it("relevé hors réseau sur deux tablettes ; le conflit se tranche sur la seconde", async () => {
    // Les deux tablettes préchargent la mission la veille, puis partent sans réseau.
    const pk = await paquetMission(ctx("koffi", J(-1)), REF);
    const pa = await paquetMission(ctx("awa", J(-1)), REF);
    expect(pk.etablissements.map((x) => x.nom)).toEqual(["Pharmacie Fictive de l'Étoile", "Dépôt Fictif du Littoral"]);
    expect(pa.etablissements[0]!.releve.constats).toEqual({});

    const k = (e: string, point: string, base: number, statut: "conforme" | "ecart", gravite: string | null, commentaire: string, saisi: string, resolution: string | null = null) => ({
      etablissement: e,
      point,
      base,
      statut,
      gravite,
      commentaire,
      saisi_le: saisi,
      resolution,
    });

    // Tablette de Koffi, à l'officine (jour 1) : tout est noté hors réseau, la photo et la signature comprises.
    const ph = { id: randomUUID(), etablissement: etab.A, nature: "photo", point: "thermosensibles", pris_le: H(0, "10:12"), sha256: sha(photo) };
    const sg = { id: randomUUID(), etablissement: etab.A, nature: "signature", point: null, pris_le: H(0, "15:40"), sha256: sha(trace) };
    const D1 = randomUUID();
    const D2 = randomUUID();
    const presence = (nom: string, partie: string, qualite: string, reunion = "ouverture", notee = H(0, "08:35")) => ({ id: randomUUID(), etablissement: etab.A, reunion, partie, nom, qualite, notee_le: notee });
    const envoiKoffi = {
      jalons: [
        { etablissement: etab.A, jalon: "ouverture", fait_le: H(0, "08:30"), position: { latitude: 6.36536, longitude: 2.41833, precision: 12 } },
        { etablissement: etab.A, jalon: "cloture", fait_le: H(0, "15:45") },
      ],
      presences: [
        presence("Koffi Dossou", "inspection", "Inspecteur principal"),
        presence("Awa Tossou", "inspection", "Inspectrice"),
        presence("Dr Fictif Hounkpè", "etablissement", "Pharmacien titulaire"),
        presence("Dr Fictif Hounkpè", "etablissement", "Pharmacien titulaire", "cloture", H(0, "15:30")),
      ],
      documents: [
        { id: D1, etablissement: etab.A, intitule: "Registre des stupéfiants", demande_le: H(0, "08:50") },
        { id: D2, etablissement: etab.A, intitule: "Relevés de température du réfrigérateur", demande_le: H(0, "08:51") },
      ],
      etats_documents: [
        { id: randomUUID(), document: D1, etat: "fourni", note_le: H(0, "09:20") },
        { id: randomUUID(), document: D2, etat: "non_fourni", observation: "Aucun relevé depuis neuf jours.", note_le: H(0, "10:05") },
      ],
      constats: [
        k(etab.A, "pharmacien_titulaire", 0, "conforme", null, "", H(0, "09:00")),
        k(etab.A, "registre_stupefiants", 0, "conforme", null, "Registre à jour.", H(0, "09:25")),
        k(etab.A, "thermosensibles", 0, "ecart", "majeur", "Pas de relevé de température depuis 9 jours.", H(0, "10:10")),
        k(etab.A, "preparations", 0, "conforme", null, "", H(0, "11:00")),
        k(etab.A, "affichage", 0, "ecart", "mineur", "Tarifs non affichés.", H(0, "11:20")),
      ],
      signatures: [{ id: randomUUID(), etablissement: etab.A, objet: "cloture", nom: "Dr Fictif Hounkpè", qualite: "Pharmacien titulaire", refus: false, fichier: sg.id, signee_le: H(0, "15:40") }],
    };

    // Tablette d'Awa, au même moment : le même point autrement vu, puis le dépôt (jour 2), conforme.
    const envoiAwa = {
      jalons: [
        { etablissement: etab.B, jalon: "ouverture", fait_le: H(1, "08:30"), position_refusee: true },
        { etablissement: etab.B, jalon: "cloture", fait_le: H(1, "11:30") },
      ],
      constats: [
        k(etab.A, "thermosensibles", 0, "ecart", "critique", "Vaccins à 14 °C dans la chambre froide.", H(0, "10:30")),
        k(etab.B, "liste_limitative", 0, "conforme", null, "", H(1, "09:00")),
        k(etab.B, "conditions_stockage", 0, "conforme", null, "", H(1, "09:40")),
        k(etab.B, "autorisation_affichee", 0, "conforme", null, "", H(1, "10:00")),
      ],
      signatures: [{ id: randomUUID(), etablissement: etab.B, objet: "cloture", nom: "M. Fictif Adjovi", qualite: "Gérant", refus: true, fichier: null, motif_refus: "Attend le pharmacien responsable, absent.", signee_le: H(1, "11:25") }],
    };

    // Retour du réseau, le soir du jour 2 : Koffi envoie ses fichiers, puis son relevé.
    expect((await deposerFichier(ctx("koffi", J(1)), REF, ph, photo)).deja).toBe(false);
    expect((await deposerFichier(ctx("koffi", J(1)), REF, sg, trace)).deja).toBe(false);
    let b = await synchroniser(ctx("koffi", J(1)), REF, envoiKoffi);
    expect(b).toMatchObject({ jalons: 2, presences: 4, documents_demandes: 2, etats_documents: 2, signatures: 1, conflits: 0 });
    expect(await ouEnEst()).toEqual(["site", "en_cours"]);
    // Coupure pendant la réponse : la tablette renvoie tout, rien n'est doublé.
    b = await synchroniser(ctx("koffi", J(1)), REF, envoiKoffi);
    expect(b).toMatchObject({ jalons: 0, presences: 0, documents_demandes: 0, etats_documents: 0, signatures: 0, conflits: 0 });
    expect(b.constats.every((x) => x.resultat === "identique")).toBe(true);

    // Awa synchronise ensuite : conflit sur la chambre froide, avec la version de Koffi.
    b = await synchroniser(ctx("awa", J(1)), REF, envoiAwa);
    expect(b.conflits).toBe(1);
    const conflit = b.constats.find((x) => x.point === "thermosensibles")!;
    expect(conflit).toMatchObject({ resultat: "conflit", revision: 1, serveur: { statut: "ecart", gravite: "majeur", saisi_par: "Koffi Dossou" } });
    expect(b.constats.filter((x) => x.point !== "thermosensibles").map((x) => x.resultat)).toEqual(["enregistre", "enregistre", "enregistre"]);
    // Les deux visites sont closes : le dossier passe au rapport préliminaire.
    expect(await ouEnEst()).toEqual(["preliminaire", "en_cours"]);
    // Elle tranche : le thermomètre de la chambre froide était en panne, la saisie de Koffi est la bonne.
    b = await synchroniser(ctx("awa", J(1)), REF, { constats: [k(etab.A, "thermosensibles", 1, "ecart", "critique", "Vaccins à 14 °C dans la chambre froide.", H(0, "10:30"), "serveur")] });
    expect(b.constats[0]).toMatchObject({ resultat: "ecarte", revision: 1 });

    const rl = await releveDeMission(sql, missionId);
    expect(rl.get(etab.A)!.constats.map((x) => [x.point, x.revision, x.gravite, x.saisi_par, x.ecartees]).sort()).toEqual([
      ["affichage", 1, "mineur", "Koffi Dossou", 0],
      ["pharmacien_titulaire", 1, null, "Koffi Dossou", 0],
      ["preparations", 1, null, "Koffi Dossou", 0],
      ["registre_stupefiants", 1, null, "Koffi Dossou", 0],
      ["thermosensibles", 1, "majeur", "Koffi Dossou", 1],
    ]);
    expect(rl.get(etab.A)!.photos).toEqual([{ point: "thermosensibles", n: 1, enAttente: 1, bloquees: 0 }]);
    expect(rl.get(etab.B)!.signatures.map((s) => [s.nom, s.refus])).toEqual([["M. Fictif Adjovi", true]]);
    // Préchargée de nouveau, la tablette d'Awa repart de la version tranchée.
    expect((await paquetMission(ctx("awa", J(1)), REF)).etablissements[0]!.releve.constats).toMatchObject({ thermosensibles: { revision: 1 } });
  });

  it("rapports versés du relevé, discutés, soumis, relus, approuvés : la conclusion est calculée", async () => {
    const f = (await ficheMission(sql, REF))!;
    // L'officine : l'écart à la référence connue est versé d'office ; l'autre attend sa référence.
    expect(await ouvrirRapport(ctx("awa", J(2)), REF, etab.A)).toEqual({ verses: 1, restants: 1 });
    const [reste] = await constatsAVerser(sql, f, etab.A, FUSEAU);
    // Comme l'écran : la discussion tracée à la clôture (signature de l'inspecté) accompagne l'écart.
    expect(reste!.discussion).toEqual({ le: J(0), avec: "Dr Fictif Hounkpè, Pharmacien titulaire" });
    await verserConstat(ctx("koffi", J(2)), REF, etab.A, reste!.constatId, {
      texte: "LOI",
      article: "art. 31 (déontologie)",
      constat: reste!.constat,
      gravite: "mineur",
      discute: true,
      discute_le: reste!.discussion!.le,
      discute_avec: reste!.discussion!.avec,
    });
    await enregistrerRapport(ctx("awa", J(2)), REF, etab.A, {
      observations: "Officine bien tenue ; chaîne du froid non surveillée.",
      niveau_risque: "moyen",
      diffusion: "restreinte",
      motivation: "Un écart majeur sur la conservation des produits thermosensibles.",
    });
    await remettrePreliminaire(ctx("koffi", J(2)), REF, etab.A);
    expect(await soumettreRapport(ctx("koffi", J(3)), REF, etab.A)).toEqual({ conclusion: "conforme_suivi" });
    // Le dépôt n'a pas encore son rapport : le dossier attend.
    expect(await ouEnEst()).toEqual(["preliminaire", "en_cours"]);

    // Le dépôt : rien à verser.
    expect(await ouvrirRapport(ctx("koffi", J(2)), REF, etab.B)).toEqual({ verses: 0, restants: 0 });
    await enregistrerRapport(ctx("koffi", J(2)), REF, etab.B, { niveau_risque: "faible", diffusion: "restreinte", motivation: "Aucun écart relevé." });
    expect(await soumettreRapport(ctx("koffi", J(3)), REF, etab.B)).toEqual({ conclusion: "conforme" });
    // Mission documentaire ou pas, un stade atteint vaut pour les précédents.
    expect(await ouEnEst()).toEqual(["rapport", "en_cours"]);

    for (const x of ["A", "B"] as const) {
      await relireRapport(ctx("chantal", J(3)), REF, etab[x]);
      await approuverRapport(ctx("herve", J(4)), REF, etab[x]);
      rapport[x] = (await ficheRapport(sql, missionId, etab[x]))!.id;
    }
    const a = (await ficheRapport(sql, missionId, etab.A))!;
    expect(a).toMatchObject({ statut: "approuve", conclusion: "conforme_suivi" });
    expect(a.ecarts.map((e) => [e.code, e.gravite, e.proposeePar, e.discuteAvec])).toEqual([
      ["M1", "majeur", "releve", "Dr Fictif Hounkpè, Pharmacien titulaire"],
      ["m1", "mineur", "releve", "Dr Fictif Hounkpè, Pharmacien titulaire"],
    ]);
  });

  it("suites : lettre signée, rapport diffusé, plan d'actions accepté, clôture signée", async () => {
    const S = ajouterMois(J(1), 6);
    for (const x of ["A", "B"] as const) {
      await preparerTransmission(ctx("koffi", J(4)), REF, etab[x]);
      const lettre = (await ficheSuites(sql, rapport[x]))!.courriers[0]!;
      await attesterSignature(ctx("marie", J(4)), REF, etab[x], lettre.id, { le: J(4) });
      await envoyerTransmission(ctx("koffi", J(5)), REF, etab[x], { envoye_le: J(5), canal: "main_propre", recu_le: J(5) });
      expect((await ficheRapport(sql, missionId, etab[x]))!.statut).toBe("diffuse");
    }
    expect((await ficheSuites(sql, rapport.A))!).toMatchObject({ statut: "attente", echeance: J(20) });
    expect(await ouEnEst()).toEqual(["plan", "en_cours"]);

    // L'officine répond dans le délai ; l'inspecteur principal évalue et accepte.
    const ecarts = Object.fromEntries((await ficheRapport(sql, missionId, etab.A))!.ecarts.map((e) => [e.code, e.id]));
    await saisirReponse(ctx("awa", J(15)), REF, etab.A, {
      recue_le: J(15),
      canal: "courriel",
      actions: [
        { ecart: ecarts.M1!, cause: "Thermomètre en panne, non remplacé.", correction: "Thermomètre remplacé.", action: "Enregistreur avec alarme et relevé quotidien.", responsable: "Pharmacien titulaire", echeance: J(45), preuve: "Facture, relevés." },
        { ecart: ecarts.m1!, correction: "Tarifs affichés à l'accueil." },
      ],
    });
    expect(await ouEnEst()).toEqual(["evaluation", "en_cours"]);
    const plan = (await ficheSuites(sql, rapport.A))!;
    for (const act of plan.reponses[0]!.actions) await donnerAvis(ctx("koffi", J(16)), REF, etab.A, act.id, { avis: "validee" });
    expect(await terminerEvaluation(ctx("koffi", J(16)), REF, etab.A, {})).toEqual({ issue: "acceptee", documents: [] });
    expect(await ouEnEst()).toEqual(["cloture", "en_cours"]);

    // Clôtures : l'officine avec une inspection de suivi ; le dépôt, sans écart, sans plan attendu.
    await preparerCloture(ctx("koffi", J(17)), REF, etab.A, {});
    await preparerCloture(ctx("herve", J(17)), REF, etab.B, { motif: "Aucun écart relevé : pas de plan d'actions attendu." });
    for (const x of ["A", "B"] as const) {
      const cl = (await ficheSuites(sql, rapport[x]))!.courriers.find((l) => l.nature === "cloture")!;
      await attesterSignature(ctx("marie", J(17)), REF, etab[x], cl.id, { le: J(17) });
    }
    await cloturerInspection(ctx("koffi", J(18)), REF, etab.A, { envoye_le: J(18), canal: "courrier", suivi: true, suivi_le: S });
    expect(await ouEnEst()).toEqual(["cloture", "en_cours"]);
    await cloturerInspection(ctx("koffi", J(18)), REF, etab.B, { envoye_le: J(18), canal: "courrier", suivi: false });
    // Les deux inspections closes : la mission l'est aussi, chaque passage inscrit au journal avec ce qui l'a provoqué.
    expect(await ouEnEst()).toEqual(["close", "clos"]);
    const passages = await sql<{ action: string; declencheur: string }[]>`
      select details->>'action' as action, details->>'declencheur' as declencheur from evenement
      where entite = 'dossier' and details ? 'declencheur' order by id`;
    expect(passages.map((x) => x.declencheur)).toEqual([
      "releve_commence", "visites_closes", "preliminaires_remis", "rapports_conclus", "rapports_diffuses", "plans_recus", "plans_acceptes", "inspections_closes",
    ]);
    expect(await ficheSuites(sql, rapport.A)).toMatchObject({ statut: "cloture", issue: "plan_accepte", suivi: true, suiviLe: S });
    expect(await ficheSuites(sql, rapport.B)).toMatchObject({ statut: "cloture", issue: "sans_plan_accepte", suivi: false });
  });

  it("décisions : certificat signé et notifié ; inspection de suivi programmée en contre-visite", async () => {
    const S = ajouterMois(J(1), 6);
    const closes = await inspectionsCloses(sql, c.herve!, J(19));
    expect(closes.map((x) => [x.etablissement.nom, x.conclusion.code, x.attendue]).sort()).toEqual([
      ["Dépôt Fictif du Littoral", "conforme", "certificat"],
      ["Pharmacie Fictive de l'Étoile", "conforme_suivi", "suivi"],
    ]);

    await preparerCertificat(ctx("herve", J(19)), rapport.B, { perimetre: "Dépôt : détention et dispensation de la liste limitative." });
    const dec = (await inspectionsCloses(sql, c.herve!, J(19), { rapportId: rapport.B }))[0]!.decision!.id;
    await signerDecision(ctx("marie", J(20)), dec, { le: J(20) });
    await notifierDecision(ctx("herve", J(21)), dec, { le: J(21), canal: "main_propre" });
    expect((await inspectionsCloses(sql, c.herve!, J(21), { rapportId: rapport.B }))[0]!.decision).toMatchObject({
      nature: "certificat",
      statut: "notifiee",
      signee: { le: J(20), par: "Marie Houngbo" },
      validite: { du: J(20) },
    });

    await deciderSuivi(ctx("herve", J(19)), rapport.A, { suivi_le: S });
    const l = aProgrammer(P, await candidats(sql, J(21)), J(21));
    expect(l.find((x) => x.id === etab.A)).toMatchObject({ suivi: S });
    const contre = await programmerMission(sql, qui("koffi"), { etablissements: [etab.A], type: "SUIVI", equipe: [id.koffi!], debut: ouvre(S), fin: ouvre(S), soumettre: true }, J(21));
    expect(contre.statut).toBe("a_valider");
    expect((await inspectionsCloses(sql, c.herve!, J(21), { rapportId: rapport.A }))[0]!.suiviProgramme).toMatchObject({ debut: ouvre(S) });
  });

  it("fiche d'inspection : note calculée du dernier rapport, certificat, contre-visite à venir ; journal intact", async () => {
    const jour = J(22);
    const a = await ficheInspection(sql, c.herve!, etab.A, jour);
    expect(a.risque).toMatchObject({ niveau: "moyen", note: 3.3, ecartsSansPoids: false });
    expect(a.risque!.facteurs.map((x) => [x.libelle, x.points])).toEqual([
      ["Niveau de risque moyen", 2.8],
      ["1 écart majeur × 0,5", 0.5],
    ]);
    expect(a.conformite).toMatchObject({ libelle: "Conforme avec suivi", niveau: "warn", reference: REF });
    expect(a.derniere).toBe(J(1));
    expect(a.aVenir).toMatchObject({ debut: ouvre(ajouterMois(J(1), 6)) });
    const b = await ficheInspection(sql, c.herve!, etab.B, jour);
    expect(b.certificat).toMatchObject({ reference: REF, valideDu: J(20) });
    expect(b.risque).toMatchObject({ niveau: "faible", note: 1.4 });
    expect([...(await notesRisque(sql, [etab.A, etab.B])).values()].map((x) => x.note)).toEqual([3.3, 1.4]);

    // Rien de ce qui a été signé, relevé ou décidé ne change ; la chaîne du journal est intacte.
    await expect(sql`update constat set gravite = 'critique' where etablissement_id = ${etab.A}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update rapport_inspection set statut = 'redaction' where id = ${rapport.A}`).rejects.toThrow();
    await expect(sql`delete from courrier_inspection`).rejects.toThrow(/ne s'efface pas/);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
