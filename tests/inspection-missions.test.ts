import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import {
  anneesSignees,
  annulerMission,
  candidats,
  choisirFormat,
  cocherPreparation,
  corrigerMission,
  feriesEntre,
  ficheMission,
  inspecteurs,
  preparation,
  programmerMission,
  renvoyerMission,
  validerMission,
} from "@/modules/inspection/missions";
import {
  aProgrammer,
  chevauche,
  controlerEquipe,
  etatPreparation,
  grilleDuMois,
  referenceDeSlug,
  referenceMission,
  slugMission,
  trimestreDe,
  validationRequise,
} from "@/modules/inspection/programmation";
import {
  abandonnerProgramme,
  enregistrerProgramme,
  ouvrirProgramme,
  programmeDe,
  renvoyerProgramme,
  signerProgramme,
  soumettreProgramme,
  viserProgramme,
} from "@/modules/inspection/programme";
import type { Parametre } from "@/modules/inspection/regles";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Programme annuel et missions d'inspection : règles pures, puis le parcours
// sur une base réelle (projet, soumission, renvoi, visa, signature, nouvelle
// version ; programmation, contrôles, renvoi, correction, validation qui
// ouvre le dossier, annulation, préparation), journal vérifié.

const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);

describe("règles de la programmation", () => {
  it("référence, trimestre, adresse", () => {
    expect(trimestreDe("2027-01-31")).toBe(1);
    expect(trimestreDe("2027-04-01")).toBe(2);
    expect(trimestreDe("2027-12-31")).toBe(4);
    expect(referenceMission(2027, 1, 4)).toBe("MIS 2027-T1-04");
    expect(referenceMission(2027, 3, 112)).toBe("MIS 2027-T3-112");
    expect(slugMission("MIS 2027-T1-04")).toBe("2027-T1-04");
    expect(referenceDeSlug("2027-T1-04")).toBe("MIS 2027-T1-04");
    expect(referenceDeSlug("2027-T5-04")).toBeNull();
    expect(referenceDeSlug("x; drop")).toBeNull();
  });

  it("validation du directeur : sauf les types dispensés, programme signé", () => {
    expect(validationRequise(P, "ROUTINE", true, false)).toBe(false);
    expect(validationRequise(P, "ROUTINE", false, false)).toBe(true);
    expect(validationRequise(P, "ROUTINE", true, true)).toBe(true);
    expect(validationRequise(P, "INOPINEE", true, false)).toBe(true);
    expect(validationRequise({ types_sans_validation: [] }, "ROUTINE", true, false)).toBe(true);
  });

  it("équipe hors des bornes, périodes qui se recouvrent", () => {
    expect(controlerEquipe(P, 2)).toBeNull();
    expect(controlerEquipe(P, 1)).toEqual({ message: "Un seul inspecteur : la règle en demande 2 à 3.", bloquant: false });
    expect(controlerEquipe({ equipe: { min: 2, max: 2, bloquant: true } }, 3)).toEqual({ message: "3 inspecteurs : la règle en demande 2.", bloquant: true });
    expect(chevauche({ debut: "2027-01-10", fin: "2027-01-12" }, { debut: "2027-01-12", fin: "2027-01-13" })).toBe(true);
    expect(chevauche({ debut: "2027-01-10", fin: "2027-01-12" }, { debut: "2027-01-13", fin: "2027-01-13" })).toBe(false);
  });

  it("préparation : le format compte comme point, prête quand les points bloquants sont faits", () => {
    const vide = etatPreparation(P, new Map(), null);
    expect([vide.faits, vide.total, vide.prete]).toEqual([0, 8, false]);
    expect(vide.manquants).toEqual(["Matériel", "Ressources"]);
    const faits = new Map([
      ["materiel", { le: new Date(), par: "K. Dossou" }],
      ["ressources", { le: new Date(), par: null }],
    ]);
    const e = etatPreparation(P, faits, "sur_site");
    expect([e.faits, e.prete, e.manquants]).toEqual([3, true, []]);
    expect(e.points.find((x) => x.code === "materiel")!.faitPar).toBe("K. Dossou");
  });

  it("à programmer : grille, pas de mission à venir, jamais inspecté ou réinspection due ; par note puis ancienneté", () => {
    const l = aProgrammer(
      P,
      [
        { id: "1", nom: "Officine récente", categorie: "OFFICINE", niveau: "moyen", derniere: "2026-11-01", aVenir: false },
        { id: "2", nom: "Grossiste à risque", categorie: "GROSSISTE", niveau: "eleve", derniere: "2025-06-01", aVenir: false },
        { id: "3", nom: "Labo jamais vu", categorie: "LBM", niveau: null, derniere: null, aVenir: false },
        { id: "4", nom: "Importateur", categorie: "IMPORTATEUR", niveau: "eleve", derniere: null, aVenir: false },
        { id: "5", nom: "Dépôt déjà prévu", categorie: "DEPOT", niveau: "eleve", derniere: null, aVenir: true },
        { id: "6", nom: "Officine ancienne", categorie: "OFFICINE", niveau: "faible", derniere: "2026-03-01", aVenir: false },
      ],
      "2026-12-09",
    );
    expect(l.map((x) => [x.nom, x.note, x.raison])).toEqual([
      ["Grossiste à risque", 4.1, "Réinspection due le 01/06/2026"],
      ["Officine ancienne", 1.4, "Pas d'inspection depuis plus de 6 mois"],
      ["Labo jamais vu", null, "Jamais inspecté dans SIRI"],
    ]);
  });

  it("à programmer : un suivi décidé ou un contrôle sur place dû passe en tête, par date", () => {
    const l = aProgrammer(
      P,
      [
        { id: "2", nom: "Grossiste à risque", categorie: "GROSSISTE", niveau: "eleve", derniere: "2025-06-01", aVenir: false },
        { id: "7", nom: "Officine sanctionnée", categorie: "OFFICINE", niveau: "moyen", derniere: "2026-11-01", aVenir: false, controle: "2027-01-20" },
        { id: "8", nom: "Officine à suivre", categorie: "OFFICINE", niveau: "faible", derniere: "2026-11-01", aVenir: false, suivi: "2027-01-05", controle: "2027-02-01" },
        { id: "9", nom: "Suivi déjà prévu", categorie: "OFFICINE", niveau: "faible", derniere: "2026-11-01", aVenir: true, suivi: "2027-01-01" },
      ],
      "2026-12-09",
    );
    expect(l.map((x) => [x.nom, x.raison])).toEqual([
      ["Officine à suivre", "Inspection de suivi décidée, à partir du 05/01/2027"],
      ["Officine sanctionnée", "Contrôle sur place d'une décision, dû le 20/01/2027"],
      ["Grossiste à risque", "Réinspection due le 01/06/2026"],
    ]);
  });

  it("grille d'un mois : du lundi au dimanche", () => {
    const g = grilleDuMois(2027, 2);
    expect(g[0]).toBe("2027-02-01");
    expect(g.at(-1)).toBe("2027-02-28");
    expect(grilleDuMois(2027, 1)[0]).toBe("2026-12-28");
    expect(grilleDuMois(2027, 1).length % 7).toBe(0);
  });
});

describe.skipIf(!ESSAI_PG_URL)("programme et missions (base réelle)", () => {
  let sql: Sql;
  let ins: Auteur;
  let dirp: Auteur;
  let dg: Auteur;
  const ids: Record<string, string> = {};
  const JOUR = "2026-12-09";

  async function compte(courriel: string, nom: string, prenom: string, role: string | null): Promise<string> {
    const [c] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom, prenom) values ('agents', ${courriel}, ${nom}, ${prenom}) returning id`;
    if (role) {
      await sql`insert into affectation (compte_id, role_id, debut) select ${c!.id}, id, '2026-01-01' from role where code = ${role}`;
    }
    return c!.id;
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_missions");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'),
        ('directeur_general', 'Directeur général', 'signataire', 'agents'), ('agent', 'Agent', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.directeur_inspection!}, 'inspection.valider'), (${r.directeur_general!}, 'inspection.signer')`;
    ids.koffi = await compte("k.dossou@essai.invalid", "Dossou", "Koffi", "inspecteur");
    ids.tossou = await compte("a.tossou@essai.invalid", "Tossou", "Awa", "inspecteur");
    ids.sabi = await compte("t.sabi@essai.invalid", "Sabi", "Tanguy", "inspecteur");
    ids.agent = await compte("agent@essai.invalid", "Agent", "Simple", "agent");
    ids.dirp = await compte("h.agossou@essai.invalid", "Agossou", "Hervé", "directeur_inspection");
    ids.dg = await compte("dg@essai.invalid", "Général", "Directeur", "directeur_general");
    ins = { compteId: ids.koffi, adresseIp: "192.0.2.20" };
    dirp = { compteId: ids.dirp, adresseIp: "192.0.2.21" };
    dg = { compteId: ids.dg, adresseIp: null };
    const etabs = await sql<{ id: string; nom: string }[]>`
      insert into etablissement (nom, categorie, commune, niveau_risque) values
        ('Pharmacie Fictive du Marché', 'OFFICINE', 'Cotonou', 'moyen'),
        ('Grossiste Fictif de Kandi', 'GROSSISTE', 'Kandi', 'eleve'),
        ('Laboratoire Fictif Sud', 'LBM', 'Porto-Novo', 'faible'),
        ('Importateur Fictif', 'IMPORTATEUR', 'Cotonou', null)
      returning id, nom`;
    for (const e of etabs) ids[e.nom] = e.id;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("programme annuel : projet, soumission, renvoi, visa, signature ; puis une nouvelle version", async () => {
    expect(await ouvrirProgramme(sql, ins, 2027)).toBe(1);
    await expect(ouvrirProgramme(sql, ins, 2027)).rejects.toThrow(/déjà en cours/);
    await expect(soumettreProgramme(sql, ins, 2027, 1)).rejects.toThrow(/inspections prévues/);
    await enregistrerProgramme(sql, ins, 2027, 1, { objectifs: "31 inspections avant le 30/06.", equipes: "Sud : binôme Dossou–Tossou.", prevus: [22, 20, 21, 21] });
    await expect(enregistrerProgramme(sql, ins, 2027, 1, { objectifs: "", equipes: "", prevus: [1, 2, 3] })).rejects.toThrow(/par trimestre/);
    await soumettreProgramme(sql, ins, 2027, 1);
    await expect(enregistrerProgramme(sql, ins, 2027, 1, { objectifs: "x", equipes: "", prevus: [1, 1, 1, 1] })).rejects.toThrow(/changé entre-temps/);
    await expect(renvoyerProgramme(sql, dirp, 2027, 1, "soumis", "")).rejects.toThrow(/motif/);
    await renvoyerProgramme(sql, dirp, 2027, 1, "soumis", "Ajouter les contre-visites.");
    let p = await programmeDe(sql, 2027);
    expect(p.enCours).toMatchObject({ statut: "brouillon", motif_renvoi: "Ajouter les contre-visites.", soumis_le: null });
    await soumettreProgramme(sql, ins, 2027, 1);
    await viserProgramme(sql, dirp, 2027, 1);
    await expect(viserProgramme(sql, dirp, 2027, 1)).rejects.toThrow(/changé entre-temps/);
    await signerProgramme(sql, dg, 2027, 1);
    p = await programmeDe(sql, 2027);
    expect(p.signe).toMatchObject({ version: 1, statut: "valide", prevus: [22, 20, 21, 21], signe_par: "Directeur Général", vise_par: "Hervé Agossou" });
    expect(p.enCours).toBeNull();
    // Une version signée ne change plus, même avec la clé serveur.
    await expect(sql`update programme_inspection set prevus = '{1,1,1,1}' where annee = 2027`).rejects.toThrow(/brouillon du programme/);
    await expect(sql`delete from programme_inspection where annee = 2027`).rejects.toThrow(/ne s'efface pas/);
    // Nouvelle version : copie de la signée ; l'abandonner laisse la signée en vigueur.
    expect(await ouvrirProgramme(sql, ins, 2027)).toBe(2);
    expect((await programmeDe(sql, 2027)).enCours).toMatchObject({ version: 2, objectifs: "31 inspections avant le 30/06." });
    await expect(abandonnerProgramme(sql, ins, 2027, 1)).rejects.toThrow(/changé entre-temps/);
    await abandonnerProgramme(sql, ins, 2027, 2);
    p = await programmeDe(sql, 2027);
    expect([p.signe?.version, p.enCours, p.versions.length]).toEqual([1, null, 1]);
  });

  it("programmer exige des réglages en vigueur", async () => {
    await expect(
      programmerMission(sql, ins, { etablissements: [ids["Pharmacie Fictive du Marché"]!], type: "ROUTINE", equipe: [ids.koffi!], debut: "2027-01-11", fin: "2027-01-11", soumettre: false }, JOUR),
    ).rejects.toThrow(/Aucun réglage d'inspection en vigueur/);
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
  });

  it("contrôle la saisie : établissements, équipe, dates, recouvrements", async () => {
    const base = { etablissements: [ids["Pharmacie Fictive du Marché"]!], type: "ROUTINE", equipe: [ids.koffi!, ids.tossou!], debut: "2027-01-11", fin: "2027-01-12", soumettre: false };
    const refus = async (s: object, motif: RegExp) => {
      const e = await programmerMission(sql, ins, { ...base, ...s }, JOUR).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ErreurMetier);
      expect((e as Error).message).toMatch(motif);
    };
    await refus({ etablissements: [] }, /au moins un établissement/);
    await refus({ equipe: [] }, /au moins un inspecteur/);
    await refus({ etablissements: [ids["Importateur Fictif"]!] }, /pas de grille/);
    await refus({ equipe: [ids.koffi!, ids.agent!] }, /n'est pas inspecteur/);
    await refus({ debut: "2026-12-01", fin: "2026-12-02" }, /dans le passé/);
    await refus({ fin: "2027-01-10" }, /précède son début/);
    await refus({ type: "INCONNU" }, /Type d'inspection inconnu/);
    await refus({ equipe: [ids.koffi!, ids.koffi!] }, /choisi deux fois/);
    expect(await sql`select 1 from mission`).toHaveLength(0);
  });

  it("une mission de routine sous un programme signé part sans validation et ouvre son dossier", async () => {
    const r = await programmerMission(
      sql,
      ins,
      { etablissements: [ids["Pharmacie Fictive du Marché"]!, ids["Laboratoire Fictif Sud"]!], type: "ROUTINE", equipe: [ids.koffi!, ids.tossou!], debut: "2027-01-11", fin: "2027-01-12", soumettre: false },
      JOUR,
    );
    expect(r).toEqual({ reference: "MIS 2027-T1-01", statut: "validee", avertissements: [] });
    const f = (await ficheMission(sql, r.reference))!;
    expect(f.dossier).toMatchObject({ numero: "RI-2026-00001", etape: "preparation", statut: "en_cours" });
    expect(f.etablissements.map((e) => e.nom)).toEqual(["Pharmacie Fictive du Marché", "Laboratoire Fictif Sud"]);
    expect(f.equipe.map((x) => x.nom)).toEqual(["Koffi Dossou", "Awa Tossou"]);
    const [d] = await sql<{ donnees: Record<string, string>; etablissement_id: string }[]>`select donnees, etablissement_id from dossier where numero = 'RI-2026-00001'`;
    expect(d!.donnees).toMatchObject({ mission: "MIS 2027-T1-01", equipe: "Koffi Dossou (principal), Awa Tossou", debut: "11/01/2027" });
    expect(d!.etablissement_id).toBe(ids["Pharmacie Fictive du Marché"]);
    // Validée : composition figée, mission ineffaçable.
    await expect(sql`delete from mission_equipe where mission_id = ${f.id}`).rejects.toThrow(/ne changent plus/);
    await expect(sql`delete from mission where id = ${f.id}`).rejects.toThrow(/ne s'efface pas/);
    await expect(annulerMission(sql, dirp, r.reference, "Erreur")).rejects.toThrow(/changé entre-temps/);
  });

  it("un inspecteur déjà en mission ne peut pas être désigné sur des dates qui se recouvrent", async () => {
    await expect(
      programmerMission(sql, ins, { etablissements: [ids["Grossiste Fictif de Kandi"]!], type: "INOPINEE", equipe: [ids.sabi!, ids.tossou!], debut: "2027-01-12", fin: "2027-01-13", soumettre: false }, JOUR),
    ).rejects.toThrow("Awa Tossou est déjà en mission MIS 2027-T1-01 du 11/01/2027 au 12/01/2027.");
  });

  it("inopinée : à valider, renvoyée, corrigée, validée ; un seul inspecteur est signalé", async () => {
    const r = await programmerMission(
      sql,
      ins,
      { etablissements: [ids["Grossiste Fictif de Kandi"]!], type: "INOPINEE", equipe: [ids.sabi!], debut: "2027-01-13", fin: "2027-01-13", soumettre: false },
      JOUR,
    );
    expect(r).toEqual({ reference: "MIS 2027-T1-02", statut: "a_valider", avertissements: ["Un seul inspecteur : la règle en demande 2 à 3."] });
    await renvoyerMission(sql, dirp, r.reference, "Ajouter un co-inspecteur.");
    expect((await ficheMission(sql, r.reference))!).toMatchObject({ statut: "a_revoir", motif: "Ajouter un co-inspecteur.", dossier: null });
    await expect(validerMission(sql, dirp, r.reference, JOUR)).rejects.toThrow(/changé entre-temps/);
    await expect(
      corrigerMission(sql, ins, r.reference, { etablissements: [ids["Grossiste Fictif de Kandi"]!], type: "INOPINEE", equipe: [ids.sabi!, ids.koffi!], debut: "2027-04-05", fin: "2027-04-05", soumettre: true }, JOUR),
    ).rejects.toThrow(/trimestre/);
    expect(
      await corrigerMission(sql, ins, r.reference, { etablissements: [ids["Grossiste Fictif de Kandi"]!], type: "INOPINEE", equipe: [ids.sabi!, ids.koffi!], debut: "2027-01-14", fin: "2027-01-14", soumettre: true }, JOUR),
    ).toEqual({ avertissements: [] });
    expect((await ficheMission(sql, r.reference))!.statut).toBe("a_valider");
    expect(await validerMission(sql, dirp, r.reference, JOUR)).toBe("RI-2026-00002");
    expect((await ficheMission(sql, r.reference))!).toMatchObject({ statut: "validee", motif: null, validePar: "Hervé Agossou" });
  });

  it("annulation d'une mission non validée : gardée, avec son motif", async () => {
    const r = await programmerMission(
      sql,
      ins,
      { etablissements: [ids["Laboratoire Fictif Sud"]!], type: "ROUTINE", equipe: [ids.sabi!, ids.tossou!], debut: "2027-02-01", fin: "2027-02-01", soumettre: true },
      JOUR,
    );
    expect(r.statut).toBe("a_valider");
    await annulerMission(sql, dirp, r.reference, "Doublon du programme.");
    expect((await ficheMission(sql, r.reference))!).toMatchObject({ statut: "annulee", motif: "Doublon du programme." });
    await expect(cocherPreparation(sql, ins, r.reference, "materiel")).rejects.toThrow(/changé entre-temps/);
  });

  it("préparation : format, points horodatés et définitifs ; prête quand matériel et ressources sont faits", async () => {
    const ref = "MIS 2027-T1-01";
    await expect(cocherPreparation(sql, ins, ref, "inconnu")).rejects.toThrow(/pas prévu/);
    await expect(choisirFormat(sql, ins, ref, "visio")).rejects.toThrow(/Format inconnu/);
    await choisirFormat(sql, ins, ref, "sur_site");
    await cocherPreparation(sql, ins, ref, "materiel");
    await expect(cocherPreparation(sql, ins, ref, "materiel")).rejects.toThrow(/déjà fait/);
    let e = preparation((await ficheMission(sql, ref))!);
    expect([e.faits, e.prete, e.manquants]).toEqual([2, false, ["Ressources"]]);
    await cocherPreparation(sql, dirp, ref, "ressources");
    e = preparation((await ficheMission(sql, ref))!);
    expect([e.faits, e.prete]).toEqual([3, true]);
    expect(e.points.find((x) => x.code === "ressources")!.faitPar).toBe("Hervé Agossou");
    await expect(sql`delete from mission_preparation`).rejects.toThrow(/ne se défait pas/);
  });

  it("à programmer : les établissements sans mission à venir ; journal intact", async () => {
    expect((await inspecteurs(sql, JOUR)).map((x) => x.nom)).toEqual(["Koffi Dossou", "Tanguy Sabi", "Awa Tossou"]);
    await sql`insert into etablissement (nom, categorie, niveau_risque) values ('Dépôt Fictif', 'DEPOT', 'eleve'), ('Dépôt Fermé', 'DEPOT', 'eleve')`;
    await sql`update etablissement set statut = 'ferme' where nom = 'Dépôt Fermé'`;
    // Les autres ont une mission à venir (l'annulée ne compte pas), ou pas de grille.
    const l = aProgrammer(P, await candidats(sql, JOUR), JOUR);
    expect(l.map((x) => [x.nom, x.note, x.raison])).toEqual([["Dépôt Fictif", 4.1, "Jamais inspecté dans SIRI"]]);
    const ops = await sql<{ op: string }[]>`select details->>'operation' as op from evenement where action = 'inspection' order by id`;
    expect(ops.map((x) => x.op)).toEqual([
      "ouverture", "modification", "soumission", "renvoi", "soumission", "visa", "signature", "ouverture", "abandon",
      "programmation", "validation", "programmation", "renvoi", "correction", "validation", "programmation", "annulation",
      "format", "preparation", "preparation",
    ]);
    expect(await verifierJournal(sql)).toEqual([]);
  });

  it("calendrier du programme : années signées, fériés de la période", async () => {
    expect(await anneesSignees(sql)).toEqual([2027]);
    await sql`insert into calendrier_ferie (jour, libelle) values ('2027-01-01', 'Jour de l''an'), ('2027-01-10', 'Fête fictive'), ('2027-03-01', 'Hors période')`;
    expect([...(await feriesEntre(sql, "2026-12-28", "2027-01-31"))]).toEqual([
      ["2027-01-01", "Jour de l'an"],
      ["2027-01-10", "Fête fictive"],
    ]);
  });
});
