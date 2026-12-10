import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { ficheMission, programmerMission, validerMission } from "@/modules/inspection/missions";
import { ouvrirRapport } from "@/modules/inspection/rapport";
import { schemaParametre } from "@/modules/inspection/regles";
import { paquetMission, releveDeMission, synchroniser, type Contexte } from "@/modules/inspection/releve";
import { controlerEtatDocument, etatCourant, schemaSynchronisation } from "@/modules/inspection/releve-regles";
import { valeursSuites } from "@/modules/inspection/suites";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Liste de présence et documents demandés sur site (migration 0020,
// EX-RI-E3.1 à E3.3) : contrôle de ce qu'envoie la tablette, puis, sur base
// réelle, synchronisation de deux tablettes (une personne une fois par
// réunion), états successifs d'un document, accès refusé documenté,
// préchargement, lecture au bureau, valeurs du rapport, immuabilité, journal.

describe("règles de présence et des documents demandés", () => {
  const etab = randomUUID();
  const heure = "2027-01-11T09:00:00+01:00";

  it("contrôle ce qu'envoie la tablette", () => {
    const p = { id: randomUUID(), etablissement: etab, reunion: "ouverture", partie: "observateur", nom: "Obs Fictif", qualite: "Ordre des pharmaciens", notee_le: heure };
    expect(schemaSynchronisation.safeParse({ presences: [p] }).success).toBe(true);
    expect(schemaSynchronisation.safeParse({ presences: [{ ...p, partie: "visiteur" }] }).success).toBe(false);
    expect(schemaSynchronisation.safeParse({ presences: [{ ...p, nom: " X " }] }).success).toBe(false);
    expect(schemaSynchronisation.safeParse({ presences: [{ ...p, reunion: "huis_clos" }] }).success).toBe(false);
    const d = { id: randomUUID(), etablissement: etab, intitule: "Registre des stupéfiants", demande_le: heure };
    expect(schemaSynchronisation.safeParse({ documents: [d] }).success).toBe(true);
    const e = { id: randomUUID(), document: d.id, note_le: heure };
    expect(schemaSynchronisation.safeParse({ etats_documents: [{ ...e, etat: "fourni" }] }).success).toBe(true);
    expect(schemaSynchronisation.safeParse({ etats_documents: [{ ...e, etat: "non_fourni", observation: "  " }] }).success).toBe(true);
    const refus = schemaSynchronisation.safeParse({ etats_documents: [{ ...e, etat: "refuse", observation: " " }] });
    expect(refus.success).toBe(false);
    expect(refus.error?.issues[0]?.message).toMatch(/accès refusé se documente/);
    expect(schemaSynchronisation.safeParse({ etats_documents: [{ ...e, etat: "refuse", observation: "Refus du titulaire." }] }).success).toBe(true);
    expect(controlerEtatDocument("non_fourni", null)).toBeNull();
  });

  it("l'état courant d'un document est le dernier noté", () => {
    expect(etatCourant([])).toBeNull();
    const l = [
      { etat: "non_fourni", note_le: "2027-01-11T09:00:00.000Z" },
      { etat: "fourni", note_le: "2027-01-11T11:00:00.000Z" },
      { etat: "refuse", note_le: "2027-01-11T10:00:00.000Z" },
    ];
    expect(etatCourant(l)?.etat).toBe("fourni");
  });

  it("les documents d'habitude d'une grille se règlent, lignes vides ignorées", () => {
    const p = structuredClone(PARAMETRE_EXEMPLE) as unknown as { grilles: Record<string, { documents?: unknown }> };
    p.grilles.OFFICINE!.documents = ["  Registre des stupéfiants ", "", "Diplôme du titulaire"];
    delete p.grilles.DEPOT!.documents;
    const r = schemaParametre.parse(p);
    expect(r.grilles.OFFICINE!.documents).toEqual(["Registre des stupéfiants", "Diplôme du titulaire"]);
    expect(r.grilles.DEPOT!.documents).toEqual([]);
    p.grilles.OFFICINE!.documents = ["X"];
    expect(schemaParametre.safeParse(p).success).toBe(false);
  });
});

describe.skipIf(!ESSAI_PG_URL)("présence et documents demandés (base réelle)", () => {
  const JOUR = "2027-01-11";
  const REF = "MIS 2027-T1-01";
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  // Ni photo ni signature ici : le stockage n'est pas sollicité.
  const ctx = (k: string): Contexte => ({ sql, stockage: {} as Stockage, compte: c[k]!, jour: JOUR, adresseIp: "192.0.2.40", fuseau: "Africa/Porto-Novo" });
  let etab = "";
  const D1 = randomUUID();
  const D2 = randomUUID();
  const ouverture = (nom: string, partie: string, qualite: string, notee_le = "2027-01-11T08:05:00+01:00") => ({
    id: randomUUID(),
    etablissement: etab,
    reunion: "ouverture",
    partie,
    nom,
    qualite,
    notee_le,
  });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_presence");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'), (${r.inspecteur!}, 'inspection.lire'),
      (${r.directeur_inspection!}, 'inspection.valider')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'), ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'), (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, responsable_nom, responsable_qualite)
      values ('Pharmacie Fictive de la Gare', 'OFFICINE', 'Cotonou', 'Dr Fictif', 'Pharmacien titulaire') returning id`;
    etab = e!.id;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(PARAMETRE_EXEMPLE)}, now())`;
    const qui = { compteId: id.koffi!, adresseIp: null };
    await programmerMission(sql, qui, { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: "2027-01-11", fin: "2027-01-12", soumettre: true }, "2026-12-09");
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("rien ne s'inscrit avant la validation de la mission", async () => {
    await expect(synchroniser(ctx("koffi"), REF, { presences: [ouverture("Koffi Dossou", "inspection", "Inspecteur principal")] })).rejects.toThrow(/pas encore validée/);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, REF, "2026-12-09");
  });

  it("inscrit les présents de l'ouverture, les documents et leurs états", async () => {
    const b = await synchroniser(ctx("koffi"), REF, {
      jalons: [{ etablissement: etab, jalon: "ouverture", fait_le: "2027-01-11T08:05:00+01:00" }],
      presences: [
        ouverture("Koffi Dossou", "inspection", "Inspecteur principal"),
        ouverture("Awa Tossou", "inspection", "Inspectrice"),
        ouverture("Dr Fictif", "etablissement", "Pharmacien titulaire"),
        ouverture("Obs Fictif", "observateur", "Ordre des pharmaciens (fictif)"),
      ],
      documents: [
        { id: D1, etablissement: etab, intitule: "Registre des stupéfiants", demande_le: "2027-01-11T08:20:00+01:00" },
        { id: D2, etablissement: etab, intitule: "Relevés de température du réfrigérateur", demande_le: "2027-01-11T08:21:00+01:00" },
      ],
      etats_documents: [
        { id: randomUUID(), document: D1, etat: "refuse", observation: "Le titulaire refuse l'accès au registre.", note_le: "2027-01-11T09:00:00+01:00" },
        { id: randomUUID(), document: D2, etat: "non_fourni", note_le: "2027-01-11T09:05:00+01:00" },
      ],
    });
    expect(b).toMatchObject({ jalons: 1, presences: 4, documents_demandes: 2, etats_documents: 2 });
  });

  it("une personne une fois par réunion ; un état plus récent devient l'état courant", async () => {
    const envoi = {
      presences: [
        // Notée aussi par l'autre tablette, autrement écrite : pas de doublon.
        ouverture("dr fictif ", "etablissement", "Titulaire"),
        { ...ouverture("Dr Fictif", "etablissement", "Pharmacien titulaire", "2027-01-11T16:00:00+01:00"), reunion: "cloture" },
        { ...ouverture("Awa Tossou", "inspection", "Inspectrice", "2027-01-11T16:00:00+01:00"), reunion: "cloture" },
      ],
      etats_documents: [{ id: randomUUID(), document: D2, etat: "fourni", note_le: "2027-01-11T11:30:00+01:00" }],
    };
    const b = await synchroniser(ctx("awa"), REF, envoi);
    expect(b).toMatchObject({ presences: 2, documents_demandes: 0, etats_documents: 1 });
    // Le même envoi repris ne crée rien.
    expect(await synchroniser(ctx("awa"), REF, envoi)).toMatchObject({ presences: 0, etats_documents: 0 });
  });

  it("refuse un état sans son document, et une heure hors de la mission", async () => {
    await expect(synchroniser(ctx("awa"), REF, { etats_documents: [{ id: randomUUID(), document: randomUUID(), etat: "fourni", note_le: "2027-01-11T12:00:00+01:00" }] })).rejects.toThrow(
      /pas encore arrivé/,
    );
    await expect(synchroniser(ctx("awa"), REF, { presences: [ouverture("Retardataire Fictif", "expert", "Expert BPF", "2026-06-01T09:00:00+01:00")] })).rejects.toThrow(/hors de la mission/);
    await expect(synchroniser(ctx("awa"), REF, { presences: [{ ...ouverture("Inconnu Fictif", "expert", "Expert"), etablissement: randomUUID() }] })).rejects.toThrow(/pas dans la mission/);
  });

  it("précharge les présents, les documents et ceux d'habitude de la grille", async () => {
    const p = await paquetMission(ctx("koffi"), REF);
    const e = p.etablissements[0]!;
    expect(e.documentsProposes).toEqual(PARAMETRE_EXEMPLE.grilles.OFFICINE!.documents);
    expect(e.releve.presences!.map((x) => [x.reunion, x.partie, x.nom])).toEqual([
      ["ouverture", "inspection", "Awa Tossou"],
      ["ouverture", "inspection", "Koffi Dossou"],
      ["ouverture", "etablissement", "Dr Fictif"],
      ["ouverture", "observateur", "Obs Fictif"],
      ["cloture", "inspection", "Awa Tossou"],
      ["cloture", "etablissement", "Dr Fictif"],
    ]);
    expect(e.releve.documents!.map((d) => [d.intitule, d.etat?.etat, d.etat?.par])).toEqual([
      ["Registre des stupéfiants", "refuse", "Koffi Dossou"],
      ["Relevés de température du réfrigérateur", "fourni", "Awa Tossou"],
    ]);
  });

  it("se lit au bureau et passe dans les valeurs du rapport", async () => {
    const r = (await releveDeMission(sql, (await ficheMission(sql, REF))!.id)).get(etab)!;
    expect(r.presences.filter((x) => x.reunion === "ouverture").map((x) => x.par)).toEqual(["Koffi Dossou", "Koffi Dossou", "Koffi Dossou", "Koffi Dossou"]);
    expect(r.documents[0]!.etat).toMatchObject({ etat: "refuse", observation: "Le titulaire refuse l'accès au registre." });

    const rc = { sql, compte: c.koffi!, jour: JOUR, fuseau: "Africa/Porto-Novo", adresseIp: null };
    await ouvrirRapport(rc, REF, etab);
    const f = (await ficheMission(sql, REF))!;
    const [rapport] = await sql<{ id: string }[]>`select id from rapport_inspection where mission_id = ${f.id} and etablissement_id = ${etab}`;
    const v = await sql.begin((tx) => valeursSuites(tx, { ...rc, pays: "bj", origine: "http://essai.invalid" }, f, f.etablissements[0]!, rapport!.id, {}));
    expect(v["rapport.presents"]).toBe(
      [
        "Ouverture : Awa Tossou, Inspectrice (équipe d'inspection) ; Koffi Dossou, Inspecteur principal (équipe d'inspection) ; Dr Fictif, Pharmacien titulaire (établissement) ; Obs Fictif, Ordre des pharmaciens (fictif) (observateur)",
        "Clôture : Awa Tossou, Inspectrice (équipe d'inspection) ; Dr Fictif, Pharmacien titulaire (établissement)",
      ].join("\n"),
    );
    expect(v["rapport.documents"]).toBe(
      ["Registre des stupéfiants — accès refusé : Le titulaire refuse l'accès au registre.", "Relevés de température du réfrigérateur — fourni"].join("\n"),
    );
  });

  it("ne se modifie ni ne s'efface, et ne s'inscrit que sur une mission validée", async () => {
    for (const t of ["visite_presence", "visite_document", "visite_document_etat"]) {
      await expect(sql.unsafe(`update ${t} set id = id`)).rejects.toThrow(/ne se modifie pas/);
      await expect(sql.unsafe(`delete from ${t}`)).rejects.toThrow(/ne se modifie pas/);
      await expect(sql.unsafe(`truncate ${t} cascade`)).rejects.toThrow(/ne s'efface pas/);
    }
    await expect(sql`insert into visite_document_etat (id, document_id, etat, observation, note_le, note_par) values (${randomUUID()}, ${D1}, 'refuse', ' ', now(), ${id.koffi!})`).rejects.toThrow(
      /check/,
    );
    const autre = await programmerMission(
      sql,
      { compteId: id.koffi!, adresseIp: null },
      { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!], debut: "2027-02-01", fin: "2027-02-01", soumettre: true },
      "2026-12-09",
    );
    const [m] = await sql<{ id: string }[]>`select id from mission where reference = ${autre.reference}`;
    await expect(
      sql`insert into visite_presence (id, mission_id, etablissement_id, reunion, partie, nom, qualite, notee_le, notee_par)
          values (${randomUUID()}, ${m!.id}, ${etab}, 'ouverture', 'inspection', 'Koffi Dossou', 'Inspecteur', now(), ${id.koffi!})`,
    ).rejects.toThrow(/mission validée/);
  });

  it("chaque synchronisation est au journal, intact", async () => {
    const l = await sql<{ details: { geste: string; presences?: number; documents_demandes?: number; etats_documents?: number } }[]>`
      select details from evenement where entite = 'mission' and details->>'geste' = 'synchronisation' order by id`;
    expect(l.map((x) => [x.details.presences, x.details.documents_demandes, x.details.etats_documents])).toEqual([
      [4, 2, 2],
      [2, 0, 1],
    ]);
    expect(await verifierJournal(sql)).toEqual([]);
  });

  it("une erreur de la tablette ne laisse rien d'inscrit", async () => {
    const avant = await sql<{ n: number }[]>`select count(*)::int as n from visite_presence`;
    await expect(
      synchroniser(ctx("koffi"), REF, {
        presences: [ouverture("Expert Fictif", "expert", "Expert BPF")],
        etats_documents: [{ id: randomUUID(), document: randomUUID(), etat: "fourni", note_le: "2027-01-11T12:00:00+01:00" }],
      }),
    ).rejects.toBeInstanceOf(ErreurMetier);
    expect(await sql<{ n: number }[]>`select count(*)::int as n from visite_presence`).toEqual(avant);
  });
});
